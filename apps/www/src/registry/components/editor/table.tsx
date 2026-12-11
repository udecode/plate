'use client';

import { cn } from 'cn';
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  AlignVerticalJustifyCenterIcon,
  ArrowDown,
  ArrowDownAZIcon,
  ArrowDownToLineIcon,
  ArrowDownZAIcon,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpToLineIcon,
  BetweenVerticalEndIcon,
  BetweenVerticalStartIcon,
  BoldIcon,
  CheckIcon,
  ClipboardCopyIcon,
  Columns3Icon,
  CombineIcon,
  CopyIcon,
  EraserIcon,
  Grid2X2Icon,
  GripHorizontal,
  GripVertical,
  ItalicIcon,
  MinusIcon,
  PaintBucketIcon,
  PinIcon,
  PlusIcon,
  Rows3Icon,
  SlidersHorizontalIcon,
  SquareSplitHorizontalIcon,
  TableIcon,
  Trash2Icon,
  UnderlineIcon,
  UngroupIcon,
  XIcon,
} from 'lucide-react';
import {
  defineIndex,
  ElementApi,
  type NodeKey,
  RangeApi,
  SelectionApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import {
  BoldPlugin,
  type Editor,
  type EditorElementProps,
  EditorElement,
  ItalicPlugin,
  TextAlignPlugin,
  UnderlinePlugin,
  useEditor,
  useEditorIndex,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
  useSelectionFragmentProp,
} from 'platejs/react';
import type {
  TableElement as TableElementNode,
  TableResize,
} from 'platejs/table';
import {
  type TableControlsAxisAnchor,
  type TableControlsColumnClickEvent,
  type TableResizeHandle,
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
  useTableControls,
} from 'platejs/table/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button, buttonVariants } from '@/components/ui/button';
import { startBlockDrag } from '@/registry/components/editor/dnd';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarMenuGroup,
} from '@/registry/components/editor/toolbar';
import { useFloatingToolbarVisibility } from '@/registry/components/editor/toolbar-overlay';

import {
  ColorDropdownMenuItems,
  DEFAULT_BACKGROUND_COLORS,
} from './font-color-toolbar-button';

const TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT = 1200;

const TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS = 150;

/**
 * Turns off the generic column sort and CSV copy for tables whose host owns
 * row order and export, such as formula ledgers where sorting would rewrite
 * cell references.
 */
export const TableDataToolsContext = React.createContext({
  csv: true,
  sort: true,
});

const contentRows = (table: HTMLTableElement) =>
  Array.from(table.rows).filter(
    (row) =>
      row.closest('table') === table &&
      !row.hasAttribute('data-editor-root-chrome-ignore')
  );

export type TableLockState = Readonly<{
  borderBottomLocked: boolean;
  borderLeftLocked: boolean;
  borderNoneLocked: boolean;
  borderOuterLocked: boolean;
  borderRightLocked: boolean;
  borderTopLocked: boolean;
  cellFormatLocked: boolean;
  columnDeleteLocked: boolean;
  columnInsertAfterLocked: boolean;
  columnInsertBeforeLocked: boolean;
  columnInsertLocked: boolean;
  rowDeleteLocked: boolean;
  rowInsertAfterLocked: boolean;
  rowInsertBeforeLocked: boolean;
  selectionContentLocked: boolean;
  sortLocked: boolean;
  splitCellColumnsLocked: boolean;
  splitCellRowsLocked: boolean;
  tableContainsLocked: boolean;
  tableLocked: boolean;
  unmergeLocked: boolean;
}>;

const UNLOCKED_TABLE_STATE: TableLockState = Object.freeze({
  borderBottomLocked: false,
  borderLeftLocked: false,
  borderNoneLocked: false,
  borderOuterLocked: false,
  borderRightLocked: false,
  borderTopLocked: false,
  cellFormatLocked: false,
  columnDeleteLocked: false,
  columnInsertAfterLocked: false,
  columnInsertBeforeLocked: false,
  columnInsertLocked: false,
  rowDeleteLocked: false,
  rowInsertAfterLocked: false,
  rowInsertBeforeLocked: false,
  selectionContentLocked: false,
  sortLocked: false,
  splitCellColumnsLocked: false,
  splitCellRowsLocked: false,
  tableContainsLocked: false,
  tableLocked: false,
  unmergeLocked: false,
});

export const tableLockStateEqual = (
  left: TableLockState,
  right: TableLockState
): boolean =>
  left === right ||
  (left.tableLocked === right.tableLocked &&
    left.tableContainsLocked === right.tableContainsLocked &&
    left.cellFormatLocked === right.cellFormatLocked &&
    left.selectionContentLocked === right.selectionContentLocked &&
    left.rowInsertBeforeLocked === right.rowInsertBeforeLocked &&
    left.rowInsertAfterLocked === right.rowInsertAfterLocked &&
    left.rowDeleteLocked === right.rowDeleteLocked &&
    left.columnInsertLocked === right.columnInsertLocked &&
    left.columnInsertBeforeLocked === right.columnInsertBeforeLocked &&
    left.columnInsertAfterLocked === right.columnInsertAfterLocked &&
    left.columnDeleteLocked === right.columnDeleteLocked &&
    left.sortLocked === right.sortLocked &&
    left.splitCellColumnsLocked === right.splitCellColumnsLocked &&
    left.splitCellRowsLocked === right.splitCellRowsLocked &&
    left.unmergeLocked === right.unmergeLocked &&
    left.borderTopLocked === right.borderTopLocked &&
    left.borderBottomLocked === right.borderBottomLocked &&
    left.borderLeftLocked === right.borderLeftLocked &&
    left.borderRightLocked === right.borderRightLocked &&
    left.borderNoneLocked === right.borderNoneLocked &&
    left.borderOuterLocked === right.borderOuterLocked);

const splitTableChildren = (
  children: React.ReactNode,
  repeatHeaderRows: number
): { body: React.ReactNode; header: React.ReactNode } | null => {
  if (repeatHeaderRows <= 0) return null;

  if (Array.isArray(children) && Array.isArray(children[0])) {
    const [rowNodes, ...trailing] = children;

    if (rowNodes.length <= repeatHeaderRows) return null;

    return {
      body: [rowNodes.slice(repeatHeaderRows), ...trailing],
      header: rowNodes.slice(0, repeatHeaderRows),
    };
  }

  const flat = React.Children.toArray(children);

  if (flat.length <= repeatHeaderRows) return null;

  return {
    body: flat.slice(repeatHeaderRows),
    header: flat.slice(0, repeatHeaderRows),
  };
};

const isHeaderRowElement = (row: unknown): boolean =>
  ElementApi.isElement(row) &&
  row.children.some((cell) => ElementApi.isElement(cell)) &&
  row.children.every(
    (cell) => !ElementApi.isElement(cell) || cell.header === true
  );

const countSafeLeadingHeaderRows = (rows: readonly unknown[]): number => {
  let count = 0;

  while (count < rows.length && isHeaderRowElement(rows[count])) {
    count += 1;
  }

  while (count > 0) {
    let crossesBoundary = false;

    for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
      const row = rows[rowIndex];

      if (!ElementApi.isElement(row)) continue;
      for (const cell of row.children) {
        if (!ElementApi.isElement(cell)) continue;
        const rowSpan =
          typeof cell.rowSpan === 'number' && cell.rowSpan > 1
            ? Math.floor(cell.rowSpan)
            : 1;

        if (rowIndex + rowSpan > count) {
          crossesBoundary = true;
          break;
        }
      }
      if (crossesBoundary) break;
    }

    if (!crossesBoundary) break;
    count -= 1;
  }

  return count;
};

/**
 * Derives per-command `BaseLockPlugin` states for a table and its current
 * selection using the same write-target rules as `BaseLockPlugin` and
 * `BaseTablePlugin`. Returns an O(1) constant when no lock exists in the table.
 */
export function readTableLockState(
  editor: Editor,
  tableElement?: TableElementNode | null
): TableLockState {
  const tablePlugin = editor.plugin(TablePlugin);
  const lock = editor.plugin(BaseLockPlugin);

  if (!tablePlugin.installed || !lock.installed) return UNLOCKED_TABLE_STATE;

  const selection = tablePlugin.read.selection();
  const table = tableElement ?? selection?.table[0] ?? null;

  if (!table) return UNLOCKED_TABLE_STATE;

  const tableKey = editor.key(table);

  if (!tableKey) return UNLOCKED_TABLE_STATE;

  const tableLocked = lock.read.isLocked(tableKey);
  const tableContainsLocked = tableLocked || lock.read.containsLocked(tableKey);

  if (!tableContainsLocked) return UNLOCKED_TABLE_STATE;

  const rows = table.children.filter((child) => ElementApi.isElement(child));
  const rowCount = rows.length;
  const anyRowLocked =
    tableLocked ||
    rows.some((row) => {
      const rowKey = editor.key(row);

      return Boolean(rowKey && lock.read.isLocked(rowKey));
    });
  const selectedCells =
    selection && editor.key(selection.table[0]) === tableKey
      ? selection.cells
      : [];

  type CellMeta = Readonly<{
    col: number;
    colSpan: number;
    containsLocked: boolean;
    isLocked: boolean;
    row: number;
    rowSpan: number;
  }>;

  const allCells: CellMeta[] = [];
  const selectedCellMeta: CellMeta[] = [];
  const selectedKeys = new Set(selectedCells.map(([cell]) => editor.key(cell)));
  let colCount = 0;

  for (const row of rows) {
    for (const cell of row.children) {
      if (!ElementApi.isElement(cell)) continue;
      const cellKey = editor.key(cell);

      if (!cellKey) continue;
      const info = tablePlugin.read.cell({ at: cellKey });

      if (!info) continue;
      const cellIsLocked = tableLocked || lock.read.isLocked(cellKey);
      const cellContainsLocked =
        cellIsLocked || lock.read.containsLocked(cellKey);
      const meta: CellMeta = {
        col: info.col,
        colSpan: info.colSpan,
        containsLocked: cellContainsLocked,
        isLocked: cellIsLocked,
        row: info.row,
        rowSpan: info.rowSpan,
      };

      allCells.push(meta);
      if (selectedKeys.has(cellKey)) selectedCellMeta.push(meta);
      colCount = Math.max(colCount, info.col + info.colSpan);
    }
  }

  const cellFormatLocked =
    tableLocked || selectedCellMeta.some((cell) => cell.isLocked);
  const selectionContentLocked =
    tableLocked || selectedCellMeta.some((cell) => cell.containsLocked);

  const hasSelected = selectedCellMeta.length > 0;
  let minRow = Number.POSITIVE_INFINITY;
  let maxRow = -1;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = -1;
  const selectedRows = new Set<number>();
  const selectedCols = new Set<number>();

  for (const cell of selectedCellMeta) {
    minRow = Math.min(minRow, cell.row);
    maxRow = Math.max(maxRow, cell.row + cell.rowSpan - 1);
    minCol = Math.min(minCol, cell.col);
    maxCol = Math.max(maxCol, cell.col + cell.colSpan - 1);
    for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
      selectedRows.add(r);
    }
    for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
      selectedCols.add(c);
    }
  }

  const rowBoundaryCrossesLockedSpan = (boundaryRow: number) =>
    tableLocked ||
    allCells.some(
      (cell) =>
        cell.isLocked &&
        cell.row < boundaryRow &&
        cell.row + cell.rowSpan - 1 >= boundaryRow
    );
  const colBoundaryCrossesLockedSpan = (boundaryCol: number) =>
    anyRowLocked ||
    allCells.some(
      (cell) =>
        cell.isLocked &&
        cell.col < boundaryCol &&
        cell.col + cell.colSpan - 1 >= boundaryCol
    );

  const rowInsertBeforeLocked = hasSelected
    ? minRow === 0
      ? tableLocked
      : rowBoundaryCrossesLockedSpan(minRow)
    : tableLocked;
  const rowInsertAfterLocked = hasSelected
    ? maxRow + 1 >= rowCount
      ? tableLocked
      : rowBoundaryCrossesLockedSpan(maxRow + 1)
    : tableLocked;
  const rowDeleteLocked =
    tableLocked ||
    (hasSelected && selectedRows.size >= rowCount && tableContainsLocked) ||
    [...selectedRows].some((r) => {
      const rowNode = rows[r];
      const rowKey = rowNode ? editor.key(rowNode) : null;

      return Boolean(rowKey && lock.read.containsLocked(rowKey));
    });

  const columnInsertLocked = anyRowLocked;
  const columnInsertBeforeLocked = hasSelected
    ? minCol === 0
      ? anyRowLocked
      : colBoundaryCrossesLockedSpan(minCol)
    : anyRowLocked;
  const columnInsertAfterLocked = hasSelected
    ? maxCol + 1 >= colCount
      ? anyRowLocked
      : colBoundaryCrossesLockedSpan(maxCol + 1)
    : anyRowLocked;
  const columnDeleteLocked =
    tableLocked ||
    (hasSelected && selectedCols.size >= colCount && tableContainsLocked) ||
    allCells.some((cell) => {
      if (!cell.containsLocked) return false;
      for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
        if (selectedCols.has(c)) return true;
      }

      return false;
    });

  let leadingHeaderRows = 0;

  while (
    leadingHeaderRows < rows.length &&
    isHeaderRowElement(rows[leadingHeaderRows])
  ) {
    leadingHeaderRows += 1;
  }

  const sortLocked =
    tableLocked ||
    rows.slice(leadingHeaderRows).some((row) => {
      const rowKey = editor.key(row);

      return Boolean(rowKey && lock.read.containsLocked(rowKey));
    });

  const borderTopLocked =
    cellFormatLocked ||
    (hasSelected &&
      minRow > 0 &&
      allCells.some(
        (cell) =>
          cell.isLocked &&
          cell.row + cell.rowSpan === minRow &&
          cell.col <= maxCol &&
          cell.col + cell.colSpan - 1 >= minCol
      ));
  const borderLeftLocked =
    cellFormatLocked ||
    (hasSelected &&
      minCol > 0 &&
      allCells.some(
        (cell) =>
          cell.isLocked &&
          cell.col + cell.colSpan === minCol &&
          cell.row <= maxRow &&
          cell.row + cell.rowSpan - 1 >= minRow
      ));
  const rowLockedAt = (rowIndex: number) => {
    if (tableLocked) return true;
    const rowNode = rows[rowIndex];
    const rowKey = rowNode ? editor.key(rowNode) : null;

    return Boolean(rowKey && lock.read.isLocked(rowKey));
  };
  const unmergeLocked =
    tableLocked ||
    selectedCellMeta.some((cell) => {
      if (cell.colSpan === 1 && cell.rowSpan === 1) return false;
      if (cell.isLocked) return true;
      for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
        if (rowLockedAt(r)) return true;
      }

      return false;
    });
  const splitCellRowsLocked =
    tableLocked ||
    cellFormatLocked ||
    (hasSelected &&
      allCells.some(
        (cell) =>
          cell.isLocked &&
          cell.row <= minRow &&
          cell.row + cell.rowSpan - 1 >= minRow
      ));
  const splitCellColumnsLocked =
    tableLocked ||
    cellFormatLocked ||
    (hasSelected &&
      (rowLockedAt(minRow) ||
        allCells.some(
          (cell) =>
            cell.isLocked &&
            cell.col <= minCol &&
            cell.col + cell.colSpan - 1 >= minCol
        )));

  const borderRightLocked = cellFormatLocked;
  const borderBottomLocked = cellFormatLocked;
  const borderNoneLocked = borderTopLocked || borderLeftLocked;
  const borderOuterLocked = borderTopLocked || borderLeftLocked;

  return {
    borderBottomLocked,
    borderLeftLocked,
    borderNoneLocked,
    borderOuterLocked,
    borderRightLocked,
    borderTopLocked,
    cellFormatLocked,
    columnDeleteLocked,
    columnInsertAfterLocked,
    columnInsertBeforeLocked,
    columnInsertLocked,
    rowDeleteLocked,
    rowInsertAfterLocked,
    rowInsertBeforeLocked,
    selectionContentLocked,
    sortLocked,
    splitCellColumnsLocked,
    splitCellRowsLocked,
    tableContainsLocked,
    tableLocked,
    unmergeLocked,
  };
}

type TablePageSlice = Readonly<{
  height: number;
  id: string;
  top: number;
}>;

const sameTablePageSlices = (
  left: readonly TablePageSlice[],
  right: readonly TablePageSlice[]
) =>
  left.length === right.length &&
  left.every(
    (slice, index) =>
      slice.id === right[index].id &&
      Math.abs(slice.top - right[index].top) <= 0.5 &&
      Math.abs(slice.height - right[index].height) <= 0.5
  );

const measureTablePageSlices = (
  table: HTMLTableElement,
  wrapper: HTMLDivElement
): TablePageSlice[] | null => {
  if (table.closest('[data-editor-pagination-measuring="true"]')) return null;

  const sections: HTMLTableSectionElement[] = [];

  if (table.tHead) sections.push(table.tHead);
  for (const tbody of table.tBodies) {
    sections.push(tbody);
  }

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
  const scaleY =
    wrapper.offsetHeight > 0 ? wrapperRect.height / wrapper.offsetHeight : 1;
  const zoom = Number.isFinite(scaleY) && scaleY > 0.05 ? scaleY : 1;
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
        if (node.getBoundingClientRect().height > 0.5) {
          flush();
        }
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
        if (currentId === null && nodeKey) {
          currentId = nodeKey;
        }
        currentTop = Math.min(currentTop, top);
        currentBottom = Math.max(currentBottom, bottom);
      }
    }
  }

  flush();

  return slices.length > 1 ? slices : [];
};

const observeTablePageSlices = (
  table: HTMLTableElement,
  wrapper: HTMLDivElement,
  onSlices: (next: readonly TablePageSlice[]) => void
): (() => void) => {
  const tbody = table.tBodies[0];

  if (!tbody) return () => {};

  let frameId: number | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let observedGapTargets: Element[] = [];

  const scheduleMeasure = () => {
    if (frameId !== null) return;
    frameId = requestAnimationFrame(() => {
      frameId = null;
      measure();
    });
  };

  const syncResizeTargets = (): boolean => {
    const gapTargets: Element[] = [];

    for (const node of tbody.children) {
      if (
        node instanceof HTMLTableRowElement &&
        (node.getAttribute('data-editor-page-gap-row') === 'true' ||
          node.getAttribute('data-editor-page-header-mirror') === 'true')
      ) {
        gapTargets.push(node);
        if (node.firstElementChild) gapTargets.push(node.firstElementChild);
      }
    }

    if (gapTargets.length === 0) {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
        observedGapTargets = [];
      }
      return false;
    }

    if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(table);
      resizeObserver.observe(wrapper);
    }

    if (!resizeObserver) return true;

    const sameTargets =
      gapTargets.length === observedGapTargets.length &&
      gapTargets.every((target, index) => target === observedGapTargets[index]);

    if (!sameTargets) {
      for (const prev of observedGapTargets) {
        resizeObserver.unobserve(prev);
      }
      for (const target of gapTargets) {
        resizeObserver.observe(target);
      }
      observedGapTargets = gapTargets;
    }

    return true;
  };

  const measure = () => {
    if (!syncResizeTargets()) {
      onSlices([]);
      return;
    }
    const next = measureTablePageSlices(table, wrapper);

    if (next === null) {
      scheduleMeasure();
      return;
    }
    onSlices(next);
  };

  const mutationObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(measure)
      : null;

  mutationObserver?.observe(table, { childList: true });
  mutationObserver?.observe(tbody, { childList: true });
  measure();

  return () => {
    if (frameId !== null) cancelAnimationFrame(frameId);
    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
  };
};

function useTablePageSlices(
  tableRef: React.RefObject<HTMLTableElement | null>,
  wrapperRef: React.RefObject<HTMLDivElement | null>
): readonly TablePageSlice[] {
  const [slices, setSlices] = React.useState<readonly TablePageSlice[]>([]);

  React.useLayoutEffect(() => {
    const table = tableRef.current;
    const wrapper = wrapperRef.current;

    if (!table || !wrapper) return undefined;

    return observeTablePageSlices(table, wrapper, (next) => {
      setSlices((prev) => (sameTablePageSlices(prev, next) ? prev : next));
    });
  }, [tableRef, wrapperRef]);

  return slices;
}

type InitialTablePointer = Readonly<{
  buttons: number;
  clientX: number;
  clientY: number;
  pointerType: string;
  target: Element;
}>;

function TableControls({
  controlColumnWidth,
  deferColumnResize,
  element,
  hasStoredColumnWidths,
  initialPointer,
  tableNodeKey,
  tableRef,
  wrapperEl,
  wrapperRef,
  onMenuOpenChange,
  onResize,
  onResizeEnd,
  onResizeStart,
}: {
  controlColumnWidth: number;
  deferColumnResize: boolean;
  element: EditorElementProps<typeof TablePlugin>['element'];
  hasStoredColumnWidths: boolean;
  initialPointer: InitialTablePointer | null;
  tableNodeKey: NodeKey;
  tableRef: React.RefObject<HTMLTableElement | null>;
  wrapperEl: HTMLDivElement;
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  onMenuOpenChange: (open: boolean) => void;
  onResize: (resize: TableResize) => void;
  onResizeEnd: () => void;
  onResizeStart: (handle: TableResizeHandle) => void;
}) {
  const editor = useEditor();
  const dataTools = React.useContext(TableDataToolsContext);
  const [columnMenu, setColumnMenu] = React.useState<{
    anchor: TableControlsAxisAnchor | null;
    canClear: boolean;
    canColor: boolean;
    canDelete: boolean;
    canDistribute: boolean;
    canDuplicate: boolean;
    canHeader: boolean;
    canInsertAfter: boolean;
    canInsertBefore: boolean;
    canSort: boolean;
    colIndex: number;
    isHeader: boolean;
    next: boolean;
    previous: boolean;
    rtl: boolean;
  } | null>(null);
  const isColumnMenuOpen = columnMenu !== null;

  React.useEffect(() => {
    if (!isColumnMenuOpen) return undefined;
    onMenuOpenChange(true);

    return () => {
      onMenuOpenChange(false);
    };
  }, [isColumnMenuOpen, onMenuOpenChange]);

  const isAxisLocked = React.useCallback(
    (axis: 'column' | 'row', index: number) => {
      const lock = editor.plugin(BaseLockPlugin);

      if (!lock.installed) return false;
      if (lock.read.isLocked(tableNodeKey)) return true;
      if (axis === 'row') {
        const rowNode = element.children[index];
        const rowKey = rowNode ? editor.key(rowNode) : null;

        return Boolean(rowKey && lock.read.containsLocked(rowKey));
      }

      const tableRead = editor.plugin(TablePlugin).read;

      for (const row of element.children) {
        if (!ElementApi.isElement(row)) continue;
        for (const cell of row.children) {
          if (!ElementApi.isElement(cell)) continue;
          const cellKey = editor.key(cell);
          const info = tableRead.cell({ at: cellKey });

          if (
            info &&
            info.col <= index &&
            info.col + info.colSpan - 1 >= index &&
            lock.read.containsLocked(cellKey)
          ) {
            return true;
          }
        }
      }

      return false;
    },
    [editor, element, tableNodeKey]
  );

  const handleColumnHandleClick = React.useCallback(
    (event: TableControlsColumnClickEvent) => {
      const authored = editor.plugin(AuthoredPlugin);
      const authoredView = authored.installed ? authored.read.view() : null;
      const authoredPreview =
        authoredView !== null && 'preview' in authoredView;
      const suggesting =
        authoredView !== null &&
        'intent' in authoredView &&
        authoredView.intent === 'propose';
      const gridLocked = Boolean(
        authored.installed && authored.read.gridLocked(element)
      );
      const locked = isAxisLocked('column', event.colIndex);
      const tableRead = editor.plugin(TablePlugin).read;
      const hasSpans = element.children.some(
        (row) =>
          ElementApi.isElement(row) &&
          row.children.some((cell) => {
            if (!ElementApi.isElement(cell)) return false;
            const info = tableRead.cell({ at: editor.key(cell) });

            return Boolean(info && (info.colSpan > 1 || info.rowSpan > 1));
          })
      );
      const canMove = (to: 'next' | 'previous') =>
        !locked &&
        !authoredPreview &&
        tableRead.canMoveColumn({ at: element, from: event.colIndex, to });
      const canMutateColumn = !locked && !gridLocked && !authoredPreview;
      const headerState = tableRead.header({
        at: element,
        colIndex: event.colIndex,
        scope: 'column',
      });

      if (!authoredPreview) {
        editor
          .plugin(TablePlugin)
          .update.select({ at: element, colIndex: event.colIndex });
      }
      event.setMenuOpen(true);
      setColumnMenu({
        anchor: event.anchor,
        canClear: !locked && !authoredPreview && event.cellPaths.length > 0,
        canColor: canMutateColumn && event.cellPaths.length > 0,
        canDelete: canMutateColumn && event.deleteTarget !== null,
        canDistribute: canMutateColumn && !suggesting && hasStoredColumnWidths,
        canDuplicate:
          canMutateColumn &&
          event.deleteTarget !== null &&
          !(suggesting && hasSpans),
        canHeader: canMutateColumn && headerState !== null,
        canInsertAfter: canMutateColumn && event.insertAfter !== null,
        canInsertBefore: canMutateColumn && event.insertBefore !== null,
        canSort:
          dataTools.sort &&
          canMutateColumn &&
          tableRead.canSortColumn({ at: element, colIndex: event.colIndex }),
        colIndex: event.colIndex,
        isHeader: headerState === true,
        next: canMove('next'),
        previous: canMove('previous'),
        rtl: event.rtl,
      });
    },
    [dataTools.sort, editor, element, hasStoredColumnWidths, isAxisLocked]
  );

  const controls = useTableControls({
    controlColumnWidth,
    deferColumnResize,
    element,
    isAxisLocked,
    onColumnHandleClick: handleColumnHandleClick,
    onResize,
    onResizeEnd,
    onResizeStart,
    tableRef,
    wrapperRef,
  });

  const columnSelectionFor = (colIndex: number) => {
    const paths = controls.getColumnCellPaths(colIndex);

    return paths.length > 0
      ? SelectionApi.nodes([paths[0], ...paths.slice(1)], { mode: 'block' })
      : null;
  };

  const lockState = useEditorSelector(
    (innerEditor) => readTableLockState(innerEditor, element),
    {
      dependsOn: [
        'structure',
        'properties',
        'selection',
        'authored',
        'readOnly',
      ],
      equalityFn: tableLockStateEqual,
    }
  );
  const menuLeft = columnMenu?.rtl ? 'next' : 'previous';
  const menuRight = columnMenu?.rtl ? 'previous' : 'next';
  const extendRowProps = controls.getExtendBarProps('row');
  const extendColProps = controls.getExtendBarProps('column');
  const pageSlices = useTablePageSlices(tableRef, wrapperRef);
  const wrapperPropsRef = React.useRef(controls.wrapperProps);

  React.useLayoutEffect(() => {
    wrapperPropsRef.current = controls.wrapperProps;
  });

  React.useEffect(() => {
    const handlePointerDownCapture = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerDownCapture?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerEnter = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerEnter?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerLeave = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerLeave?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerMove = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerMove?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerUp = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerUp?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };

    wrapperEl.addEventListener('pointerdown', handlePointerDownCapture, {
      capture: true,
    });
    wrapperEl.addEventListener('pointerenter', handlePointerEnter);
    wrapperEl.addEventListener('pointerleave', handlePointerLeave);
    wrapperEl.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    wrapperEl.addEventListener('pointerup', handlePointerUp);

    return () => {
      wrapperEl.removeEventListener('pointerdown', handlePointerDownCapture, {
        capture: true,
      });
      wrapperEl.removeEventListener('pointerenter', handlePointerEnter);
      wrapperEl.removeEventListener('pointerleave', handlePointerLeave);
      wrapperEl.removeEventListener('pointermove', handlePointerMove);
      wrapperEl.removeEventListener('pointerup', handlePointerUp);
      wrapperEl.removeAttribute('data-table-hovered');
    };
  }, [wrapperEl]);

  React.useEffect(() => {
    if (!initialPointer || !wrapperEl.contains(initialPointer.target)) return;
    wrapperPropsRef.current.onPointerEnter?.(
      initialPointer as unknown as React.PointerEvent<HTMLDivElement>
    );
    wrapperPropsRef.current.onPointerMove?.(
      initialPointer as unknown as React.PointerEvent<HTMLDivElement>
    );
  }, [initialPointer, wrapperEl]);

  return (
    <div className="relative h-full w-full">
      <div
        {...controls.dragIndicatorProps}
        className={cn(
          'pointer-events-none absolute z-36 hidden w-[3px] [translate:-1.5px_0]',
          pageSlices.length > 1 ? 'top-0 h-0' : 'inset-y-0 bg-ring/70'
        )}
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
        data-table-drag-indicator="true"
      >
        {pageSlices.length > 1 &&
          pageSlices.map((slice) => (
            <div
              key={slice.id}
              className="absolute inset-x-0 bg-ring/70"
              data-table-indicator-segment="drag"
              style={{ height: slice.height, top: slice.top }}
            />
          ))}
      </div>
      <div
        {...controls.hoverIndicatorProps}
        className={cn(
          'pointer-events-none absolute z-35 hidden w-[3px] [translate:-1.5px_0]',
          pageSlices.length > 1 ? 'top-0 h-0' : 'inset-y-0 bg-ring/80'
        )}
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
      >
        {pageSlices.length > 1 &&
          pageSlices.map((slice) => (
            <div
              key={slice.id}
              className="absolute inset-x-0 bg-ring/80"
              data-table-indicator-segment="hover"
              style={{ height: slice.height, top: slice.top }}
            />
          ))}
      </div>
      {!controls.authoredPreview && !controls.gridLocked && (
        <>
          {!lockState.tableLocked && (
            <button
              {...extendRowProps}
              aria-label="Add row"
              className={cn(
                // The before: bridge fills the 4px gap above the bar, so the
                // pointer never leaves the wrapper on its way to the button.
                'pointer-events-auto absolute -bottom-6 start-4 end-0 z-30 flex h-5 items-center justify-center rounded-md border border-transparent bg-muted/50 text-muted-foreground/70 transition-[opacity,background-color,color] duration-100 select-none before:absolute before:inset-x-0 before:-top-1.25 before:h-1.25',
                'cursor-pointer touch-none hover:border-border/80 hover:bg-accent hover:text-foreground',
                'opacity-0 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
                controls.extendPreview?.axis === 'row' &&
                  'border-ring bg-accent opacity-100'
              )}
              contentEditable={false}
              data-editor-root-chrome-ignore="true"
              title="Click to add a row, or drag to add or remove empty rows"
              type="button"
            >
              {controls.extendPreview?.axis === 'row' &&
              controls.extendPreview.delta !== 0 ? (
                <span className="text-xs font-medium">
                  {controls.extendPreview.delta > 0
                    ? `+${controls.extendPreview.delta}`
                    : controls.extendPreview.delta}
                </span>
              ) : (
                <PlusIcon className="size-3.5" />
              )}
            </button>
          )}
          {!lockState.columnInsertLocked &&
            (pageSlices.length > 1 ? pageSlices : [null]).map(
              (slice, index) => (
                <button
                  key={slice?.id ?? 'unsplit'}
                  {...extendColProps}
                  aria-label="Add column"
                  className={cn(
                    'pointer-events-auto absolute -end-6 z-30 flex w-5 items-center justify-center rounded-md border border-transparent bg-muted/50 text-muted-foreground/70 transition-[opacity,background-color,color] duration-100 select-none before:absolute before:inset-y-0 before:-start-1.25 before:w-1.25',
                    slice === null && 'top-0 bottom-0',
                    'cursor-pointer touch-none hover:border-border/80 hover:bg-accent hover:text-foreground',
                    'opacity-0 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
                    controls.extendPreview?.axis === 'column' &&
                      'border-ring bg-accent opacity-100'
                  )}
                  contentEditable={false}
                  data-editor-root-chrome-ignore="true"
                  data-table-page-slice={slice === null ? undefined : index}
                  style={
                    slice === null
                      ? undefined
                      : { height: slice.height, top: slice.top }
                  }
                  title="Click to add a column, or drag to add or remove empty columns"
                  type="button"
                >
                  {controls.extendPreview?.axis === 'column' &&
                  controls.extendPreview.delta !== 0 ? (
                    <span className="text-xs font-medium">
                      {controls.extendPreview.delta > 0
                        ? `+${controls.extendPreview.delta}`
                        : controls.extendPreview.delta}
                    </span>
                  ) : (
                    <PlusIcon className="size-3.5" />
                  )}
                </button>
              )
            )}
        </>
      )}
      <div
        {...controls.overlayProps}
        className="pointer-events-none absolute inset-0 z-40 select-none"
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
        data-table-overlay="true"
        suppressContentEditableWarning={true}
      >
        {controls.columnsResizable && (
          <div
            {...controls.columnResizeProps}
            aria-label="Resize column (double-click to auto-fit)"
            aria-orientation="vertical"
            className="pointer-events-auto absolute hidden w-2 -translate-x-1/2 cursor-col-resize touch-none outline-none focus-visible:bg-ring/50"
            title="Drag to resize, double-click to auto-fit"
          />
        )}
        {!controls.authoredPreview && !controls.gridLocked && (
          <>
            <button
              {...controls.getInsertButtonProps('column')}
              aria-label="Insert column"
              className={cn(
                'pointer-events-auto absolute z-45 hidden size-4 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border border-border bg-background p-0 leading-none text-muted-foreground shadow-xs',
                'opacity-0 transition-[opacity,color,background-color,border-color] duration-100 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100'
              )}
              title="Insert column"
              type="button"
            >
              <PlusIcon className="mx-auto block size-3" />
            </button>
            {/* The overlay's z-40 stacking context sits below the z-51 control
                column cells, so the row pill starts at the first cell edge
                instead of straddling the control column. */}
            <button
              {...controls.getInsertButtonProps('row')}
              aria-label="Insert row"
              className={cn(
                'pointer-events-auto absolute z-55 hidden size-4 -translate-y-1/2 rtl:-translate-x-full cursor-pointer rounded-full border border-border bg-background p-0 leading-none text-muted-foreground shadow-xs',
                'opacity-0 transition-[opacity,color,background-color,border-color] duration-100 hover:border-primary hover:bg-primary hover:text-primary-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100'
              )}
              title="Insert row"
              type="button"
            >
              <PlusIcon className="mx-auto block size-3" />
            </button>
          </>
        )}
        {controls.rowsResizable && (
          <div
            {...controls.rowResizeProps}
            aria-label="Resize row"
            aria-orientation="horizontal"
            className="pointer-events-auto absolute hidden h-2 -translate-y-1/2 cursor-row-resize touch-none outline-none focus-visible:bg-ring/50"
          />
        )}
        <div
          {...controls.columnHandleContainerProps}
          className="group/col-handle pointer-events-auto absolute top-0 hidden h-4 w-6 -translate-x-1/2 -translate-y-1/2"
        >
          <button
            {...controls.columnHandleProps}
            aria-expanded={columnMenu !== null}
            aria-haspopup="menu"
            aria-label="Drag column or open column actions"
            data-editor-keep-selection-visible=""
            data-table-column-handle="true"
            type="button"
            className={cn(
              buttonVariants({ variant: 'outline' }),
              'absolute inset-0 h-4 w-6 p-0 text-muted-foreground has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0',
              'cursor-grab touch-none active:cursor-grabbing',
              'opacity-0 transition-[opacity,background-color,border-color,color] duration-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
              'aria-expanded:border-editor-primary! aria-expanded:bg-editor-primary! aria-expanded:text-primary-foreground! aria-expanded:opacity-100 aria-expanded:hover:bg-editor-primary! aria-expanded:hover:text-primary-foreground!',
              'group-data-[table-column-selected=true]/col-handle:border-editor-primary! group-data-[table-column-selected=true]/col-handle:bg-editor-primary! group-data-[table-column-selected=true]/col-handle:text-primary-foreground! group-data-[table-column-selected=true]/col-handle:opacity-100 group-data-[table-column-selected=true]/col-handle:hover:bg-editor-primary! group-data-[table-column-selected=true]/col-handle:hover:text-primary-foreground!'
            )}
          >
            <GripHorizontal />
          </button>
          <DropdownMenu
            modal={false}
            open={columnMenu !== null}
            onOpenChange={(open) => {
              if (!open) {
                controls.setMenuOpen(false);
                setColumnMenu(null);
              }
            }}
          >
            <DropdownMenuTrigger tabIndex={-1}>
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="center"
              data-editor-keep-selection-visible=""
              side="bottom"
              sideOffset={6}
              onFinalFocus={(event) => {
                event.preventDefault();
                editor.api.dom.focus();
              }}
            >
              {columnMenu !== null && (
                <>
                  <DropdownMenuItem
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      editor
                        .plugin(TablePlugin)
                        .update.select({ at: element, colIndex });
                    }}
                  >
                    <Columns3Icon />
                    Select column
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!columnMenu?.canInsertBefore}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      const at = controls.getColumnInsertTarget(colIndex, true);

                      if (at) {
                        editor
                          .plugin(TablePlugin)
                          .update.insertColumn({ at, before: true });
                      }
                    }}
                  >
                    <BetweenVerticalStartIcon />
                    Insert column before
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!columnMenu?.canInsertAfter}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      const at = controls.getColumnInsertTarget(
                        colIndex,
                        false
                      );

                      if (at) {
                        editor.plugin(TablePlugin).update.insertColumn({ at });
                      }
                    }}
                  >
                    <BetweenVerticalEndIcon />
                    Insert column after
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!columnMenu?.canDuplicate}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      const at = controls.getColumnDeleteTarget(colIndex);

                      if (at) {
                        editor
                          .plugin(TablePlugin)
                          .update.duplicateColumn({ at });
                      }
                    }}
                  >
                    <CopyIcon />
                    Duplicate column
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={!columnMenu?.[menuLeft]}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      editor.plugin(TablePlugin).update.moveColumn({
                        at: element,
                        from: colIndex,
                        to: menuLeft,
                      });
                    }}
                  >
                    <ArrowLeft />
                    Move column left
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!columnMenu?.[menuRight]}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      editor.plugin(TablePlugin).update.moveColumn({
                        at: element,
                        from: colIndex,
                        to: menuRight,
                      });
                    }}
                  >
                    <ArrowRight />
                    Move column right
                  </DropdownMenuItem>
                  {dataTools.sort && (
                    <>
                      <DropdownMenuSeparator />
                      {(['asc', 'desc'] as const).map((direction) => (
                        <DropdownMenuItem
                          key={direction}
                          disabled={!columnMenu?.canSort}
                          finalFocus={() => editor.api.dom.focus()}
                          onSelect={() => {
                            if (!columnMenu) return;
                            const colIndex = controls.resolveAxisIndex(
                              'column',
                              columnMenu.anchor,
                              columnMenu.colIndex
                            );

                            if (colIndex === null) return;
                            editor.plugin(TablePlugin).update.sortColumn({
                              at: element,
                              colIndex,
                              direction,
                            });
                          }}
                        >
                          {direction === 'asc' ? (
                            <ArrowDownAZIcon />
                          ) : (
                            <ArrowDownZAIcon />
                          )}
                          {direction === 'asc' ? 'Sort A → Z' : 'Sort Z → A'}
                        </DropdownMenuItem>
                      ))}
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem
                    checked={columnMenu.isHeader}
                    disabled={!columnMenu.canHeader}
                    onCheckedChange={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      editor.plugin(TablePlugin).update.toggleHeader({
                        at: element,
                        colIndex,
                        scope: 'column',
                      });
                    }}
                  >
                    <TableIcon />
                    Header column
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger disabled={!columnMenu?.canColor}>
                      <PaintBucketIcon />
                      Background color
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <ToolbarMenuGroup label="Colors">
                        <ColorDropdownMenuItems
                          className="px-2"
                          colors={DEFAULT_BACKGROUND_COLORS}
                          updateColor={(color) => {
                            if (!columnMenu) return;
                            const colIndex = controls.resolveAxisIndex(
                              'column',
                              columnMenu.anchor,
                              columnMenu.colIndex
                            );
                            const at =
                              colIndex === null
                                ? null
                                : columnSelectionFor(colIndex);

                            if (at) {
                              editor
                                .plugin(TablePlugin)
                                .update.setCellBackground({ at, color });
                            }
                            controls.setMenuOpen(false);
                            setColumnMenu(null);
                          }}
                        />
                      </ToolbarMenuGroup>
                      <DropdownMenuItem
                        onSelect={() => {
                          if (!columnMenu) return;
                          const colIndex = controls.resolveAxisIndex(
                            'column',
                            columnMenu.anchor,
                            columnMenu.colIndex
                          );
                          const at =
                            colIndex === null
                              ? null
                              : columnSelectionFor(colIndex);

                          if (at) {
                            editor
                              .plugin(TablePlugin)
                              .update.setCellBackground({ at, color: null });
                          }
                        }}
                      >
                        <EraserIcon />
                        Clear
                      </DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuItem
                    disabled={!columnMenu?.canDistribute}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      editor
                        .plugin(TablePlugin)
                        .update.distributeColumns({ at: element, width: null });
                    }}
                  >
                    <Columns3Icon />
                    Distribute columns
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!columnMenu?.canClear}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );
                      const at =
                        colIndex === null ? null : columnSelectionFor(colIndex);

                      if (at) {
                        editor.plugin(TablePlugin).update.clearCells({ at });
                      }
                    }}
                  >
                    <EraserIcon />
                    Clear contents
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={!columnMenu?.canDelete}
                    finalFocus={() => editor.api.dom.focus()}
                    onSelect={() => {
                      if (!columnMenu) return;
                      const colIndex = controls.resolveAxisIndex(
                        'column',
                        columnMenu.anchor,
                        columnMenu.colIndex
                      );

                      if (colIndex === null) return;
                      const at = controls.getColumnDeleteTarget(colIndex);

                      if (at) {
                        editor.plugin(TablePlugin).update.removeColumn({ at });
                      }
                    }}
                  >
                    <Trash2Icon />
                    Delete column
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}

function isElementRtl(node: HTMLElement | null | undefined) {
  if (!node) return false;
  const view = node.ownerDocument.defaultView ?? globalThis;

  return view.getComputedStyle(node).direction === 'rtl';
}

const TABLE_TOOLBAR_MENU_SELECTOR =
  '[role="menu"], [role="listbox"], [data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]';

const TABLE_INTERACTIVE_CHROME_SELECTOR =
  '[data-table-row-handle-slot="true"], [data-table-column-handle="true"], [data-table-overlay="true"], [data-table-extend-bar]';

const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift']);

function isInsideTableTarget(
  editor: Editor,
  tableNodeKey: NodeKey,
  target: Element
) {
  const tableNode = editor.read.nodes.get(tableNodeKey, {
    type: TablePlugin,
  })?.[0];
  const tableHostEl = tableNode
    ? editor.api.dom.resolveDOMNode(tableNode)
    : null;

  if (!tableHostEl?.contains(target)) return false;

  const tableEl = tableHostEl.querySelector('table');

  return (
    Boolean(tableEl?.contains(target)) ||
    Boolean(target.closest(TABLE_INTERACTIVE_CHROME_SELECTOR))
  );
}

function resolveInsideTableKey(
  editor: Editor,
  target: Element
): NodeKey | null {
  const editable = editor.api.dom.editable();

  if (!editable?.contains(target)) return null;

  const wrapperEl = target.closest('[data-table-wrapper="true"]');

  if (!wrapperEl || !editable.contains(wrapperEl)) return null;

  const tableKey = wrapperEl
    .closest('[data-editor-node-key]')
    ?.getAttribute('data-editor-node-key') as NodeKey | null;

  return tableKey && isInsideTableTarget(editor, tableKey, target)
    ? tableKey
    : null;
}

type ActiveTableToolbar = {
  barRef: React.RefObject<HTMLDivElement | null>;
  handleMenuOpen: boolean;
  ownedOverlayOpen: boolean;
  tableNodeKey: NodeKey;
};

type TableToolbarDismissalStore = {
  activeToolbars: Set<ActiveTableToolbar>;
  detach: (() => void) | null;
  dismissedTableKey: NodeKey | null;
  listeners: Set<() => void>;
  pendingKeyboardEntry: boolean;
};

const tableToolbarDismissals = new WeakMap<
  Editor,
  TableToolbarDismissalStore
>();

function getTableToolbarDismissalStore(editor: Editor) {
  let store = tableToolbarDismissals.get(editor);

  if (!store) {
    store = {
      activeToolbars: new Set(),
      detach: null,
      dismissedTableKey: null,
      listeners: new Set(),
      pendingKeyboardEntry: false,
    };
    tableToolbarDismissals.set(editor, store);
  }

  return store;
}

function isSelectionInTable(editor: Editor, tableNodeKey: NodeKey) {
  return editor.plugin(TablePlugin).read.selection()?.tableKey === tableNodeKey;
}

function setDismissedTableToolbar(
  editor: Editor,
  tableNodeKey: NodeKey | null
) {
  const store = getTableToolbarDismissalStore(editor);

  if (tableNodeKey !== null) {
    store.pendingKeyboardEntry = false;
  }

  if (store.dismissedTableKey === tableNodeKey) {
    syncTableToolbarDismissalListeners(editor, store);
    return;
  }

  store.dismissedTableKey = tableNodeKey;
  syncTableToolbarDismissalListeners(editor, store);

  for (const listener of store.listeners) {
    listener();
  }
}

function syncTableToolbarDismissalListeners(
  editor: Editor,
  store: TableToolbarDismissalStore
) {
  const needed =
    store.listeners.size > 0 ||
    store.activeToolbars.size > 0 ||
    store.dismissedTableKey !== null;

  if (!needed) {
    store.detach?.();
    store.detach = null;
    store.pendingKeyboardEntry = false;
    return;
  }

  if (store.detach) return;

  let activeBarDoc: Document | null = null;

  for (const active of store.activeToolbars) {
    if (active.barRef.current?.ownerDocument) {
      activeBarDoc = active.barRef.current.ownerDocument;
      break;
    }
  }

  const doc =
    activeBarDoc ??
    editor.api.dom.editable()?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);

  if (!doc) return;

  const win = doc.defaultView;
  const listenerTarget = win ?? doc;

  const onPointerDown = (event: Event) => {
    const pointerEvent = event as PointerEvent;

    if (pointerEvent.button !== 0 || pointerEvent.ctrlKey) return;

    const editable = editor.api.dom.editable();

    if (editable && !editable.isConnected) {
      setDismissedTableToolbar(editor, null);
      return;
    }

    const NodeCtor = win?.Node ?? Node;
    const ElementCtor = win?.Element ?? Element;
    const targetNode = event.target instanceof NodeCtor ? event.target : null;

    if (!targetNode) return;

    const targetEl =
      targetNode instanceof ElementCtor ? targetNode : targetNode.parentElement;

    for (const active of store.activeToolbars) {
      if (
        active.barRef.current?.contains(targetNode) ||
        ((active.ownedOverlayOpen || active.handleMenuOpen) &&
          Boolean(targetEl?.closest(TABLE_TOOLBAR_MENU_SELECTOR)))
      ) {
        return;
      }
    }

    store.pendingKeyboardEntry = false;

    const pressedTableKey = targetEl
      ? resolveInsideTableKey(editor, targetEl)
      : null;

    if (pressedTableKey) {
      setDismissedTableToolbar(editor, null);
      return;
    }

    const activeTableKey =
      store.dismissedTableKey ??
      editor.plugin(TablePlugin).read.selection()?.tableKey ??
      store.activeToolbars.values().next().value?.tableNodeKey ??
      null;

    if (activeTableKey) {
      setDismissedTableToolbar(editor, activeTableKey);
    }
  };

  const onKeyDown = (event: Event) => {
    const keyEvent = event as KeyboardEvent;

    if (store.dismissedTableKey === null) return;

    const editable = editor.api.dom.editable();

    if (editable && !editable.isConnected) {
      setDismissedTableToolbar(editor, null);
      return;
    }

    if (
      keyEvent.isComposing ||
      keyEvent.key === 'Escape' ||
      MODIFIER_KEYS.has(keyEvent.key)
    ) {
      return;
    }

    if (!isSelectionInTable(editor, store.dismissedTableKey)) {
      store.pendingKeyboardEntry = true;
    }
  };

  const stopCommit = editor.subscribeCommit(() => {
    const key = store.dismissedTableKey;

    if (key === null) return;

    if (
      !editor.read.nodes.get(key, { type: TablePlugin }) ||
      (store.pendingKeyboardEntry && isSelectionInTable(editor, key))
    ) {
      store.pendingKeyboardEntry = false;
      setDismissedTableToolbar(editor, null);
    }
  });

  // Capture on window so dismissal runs before NodeSelectionDrag stops empty-area pointerdown on document.
  listenerTarget.addEventListener('pointerdown', onPointerDown, true);
  listenerTarget.addEventListener('keydown', onKeyDown, true);

  store.detach = () => {
    listenerTarget.removeEventListener('pointerdown', onPointerDown, true);
    listenerTarget.removeEventListener('keydown', onKeyDown, true);
    stopCommit();
  };
}

function TableFloatingToolbarBase({
  authoredPreview,
  children,
  handleMenuOpen = false,
  selected,
  selectedCellCount,
  tableNodeKey,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  authoredPreview: boolean;
  handleMenuOpen?: boolean;
  selected: boolean;
  selectedCellCount: number;
  tableNodeKey: NodeKey;
}) {
  const editor = useEditor();
  const isInTable = !authoredPreview && (selected || selectedCellCount > 0);
  const subscribeDismissed = React.useCallback(
    (onStoreChange: () => void) => {
      const store = getTableToolbarDismissalStore(editor);

      store.listeners.add(onStoreChange);
      syncTableToolbarDismissalListeners(editor, store);

      return () => {
        store.listeners.delete(onStoreChange);
        syncTableToolbarDismissalListeners(editor, store);
      };
    },
    [editor]
  );
  const dismissed = React.useSyncExternalStore(
    subscribeDismissed,
    () =>
      getTableToolbarDismissalStore(editor).dismissedTableKey === tableNodeKey,
    () => false
  );
  const {
    barRef,
    onOverlayOpenChange,
    open: hasToolbarAccess,
    ownedOverlayOpen,
  } = useFloatingToolbarVisibility({
    active: isInTable && !handleMenuOpen && !dismissed,
    allowReadOnly: true,
    focusMode: 'focused',
  });

  const isSingleCellToolbarOpen =
    hasToolbarAccess && selected && selectedCellCount === 1;
  const isExpandedSelectionPending = hasToolbarAccess && selectedCellCount > 1;
  const isToolbarOpen = isSingleCellToolbarOpen || isExpandedSelectionPending;
  const [prevExpandedPending, setPrevExpandedPending] = React.useState(
    isExpandedSelectionPending
  );
  const [expandedReady, setExpandedReady] = React.useState(false);

  if (prevExpandedPending !== isExpandedSelectionPending) {
    setPrevExpandedPending(isExpandedSelectionPending);
    if (!isExpandedSelectionPending && expandedReady) {
      setExpandedReady(false);
    }
  }

  React.useEffect(() => {
    if (!isExpandedSelectionPending) return undefined;

    const timeoutId = globalThis.setTimeout(() => {
      setExpandedReady(true);
    }, TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS);

    return () => {
      globalThis.clearTimeout(timeoutId);
    };
  }, [isExpandedSelectionPending]);

  const showToolbarContent =
    isSingleCellToolbarOpen || (isExpandedSelectionPending && expandedReady);

  React.useEffect(() => {
    const store = getTableToolbarDismissalStore(editor);
    const entry: ActiveTableToolbar = {
      barRef,
      handleMenuOpen,
      ownedOverlayOpen,
      tableNodeKey,
    };

    store.activeToolbars.add(entry);
    syncTableToolbarDismissalListeners(editor, store);

    return () => {
      store.activeToolbars.delete(entry);
      syncTableToolbarDismissalListeners(editor, store);
    };
  }, [barRef, editor, handleMenuOpen, ownedOverlayOpen, tableNodeKey]);

  return (
    <FloatingPopover
      isInside={(target) => isInsideTableTarget(editor, tableNodeKey, target)}
      modal={false}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setDismissedTableToolbar(editor, tableNodeKey);
        }
      }}
      open={isToolbarOpen}
    >
      <FloatingPopoverAnchor element={children as React.ReactElement} />
      {showToolbarContent && (
        <TableFloatingToolbarContent
          {...props}
          barRef={barRef}
          onOverlayOpenChange={onOverlayOpenChange}
          singleCell={isSingleCellToolbarOpen}
          tableNodeKey={tableNodeKey}
        />
      )}
    </FloatingPopover>
  );
}

const ALIGN_ITEMS = [
  { icon: <AlignLeftIcon />, label: 'Left', value: 'left' },
  { icon: <AlignCenterIcon />, label: 'Center', value: 'center' },
  { icon: <AlignRightIcon />, label: 'Right', value: 'right' },
  { icon: <AlignJustifyIcon />, label: 'Justify', value: 'justify' },
] as const;

function TableMultiCellFormattingGroup() {
  const editor = useEditor();
  const hasBold = editor.plugin(BoldPlugin).installed;
  const hasItalic = editor.plugin(ItalicPlugin).installed;
  const hasUnderline = editor.plugin(UnderlinePlugin).installed;
  const hasAlign = editor.plugin(TextAlignPlugin).installed;
  const { boldActive, italicActive, underlineActive } = useEditorSelector(
    (innerEditor) => {
      const bold = innerEditor.plugin(BoldPlugin);
      const italic = innerEditor.plugin(ItalicPlugin);
      const underline = innerEditor.plugin(UnderlinePlugin);

      return {
        boldActive: bold.installed && bold.read.isActive(),
        italicActive: italic.installed && italic.read.isActive(),
        underlineActive: underline.installed && underline.read.isActive(),
      };
    },
    {
      equalityFn: (a, b) =>
        a.boldActive === b.boldActive &&
        a.italicActive === b.italicActive &&
        a.underlineActive === b.underlineActive,
    }
  );
  const alignValue = useSelectionFragmentProp({
    getProp: (node) =>
      ElementApi.isElement(node) ? (node.textAlign ?? 'default') : undefined,
  });

  if (!hasBold && !hasItalic && !hasUnderline && !hasAlign) return null;

  const currentAlign =
    ALIGN_ITEMS.find((item) => item.value === alignValue) ?? ALIGN_ITEMS[0];

  return (
    <ToolbarGroup>
      {hasBold && (
        <ToolbarButton
          pressed={boldActive}
          tooltip="Bold"
          onClick={() => {
            editor.plugin(BoldPlugin).update.toggle();
            editor.api.dom.focus();
          }}
        >
          <BoldIcon />
        </ToolbarButton>
      )}
      {hasItalic && (
        <ToolbarButton
          pressed={italicActive}
          tooltip="Italic"
          onClick={() => {
            editor.plugin(ItalicPlugin).update.toggle();
            editor.api.dom.focus();
          }}
        >
          <ItalicIcon />
        </ToolbarButton>
      )}
      {hasUnderline && (
        <ToolbarButton
          pressed={underlineActive}
          tooltip="Underline"
          onClick={() => {
            editor.plugin(UnderlinePlugin).update.toggle();
            editor.api.dom.focus();
          }}
        >
          <UnderlineIcon />
        </ToolbarButton>
      )}
      {hasAlign && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <ToolbarButton tooltip="Align" isDropdown>
              {currentAlign.icon}
            </ToolbarButton>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="start"
              onFinalFocus={(event) => {
                event.preventDefault();
                editor.api.dom.focus();
              }}
            >
              <DropdownMenuRadioGroup
                value={typeof alignValue === 'string' ? alignValue : ''}
                onValueChange={(nextValue) => {
                  const textAlign = editor.plugin(TextAlignPlugin);

                  if (nextValue === 'default') {
                    textAlign.update.clear();
                    return;
                  }
                  const match = ALIGN_ITEMS.find(
                    (item) => item.value === nextValue
                  );

                  if (match) textAlign.update.set(match.value);
                }}
              >
                <DropdownMenuRadioItem value="default">
                  Default
                </DropdownMenuRadioItem>
                {ALIGN_ITEMS.map((item) => (
                  <DropdownMenuRadioItem key={item.value} value={item.value}>
                    {item.icon}
                    {item.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      )}
    </ToolbarGroup>
  );
}

function TableFloatingToolbarContent({
  barRef,
  onOverlayOpenChange,
  singleCell = false,
  tableNodeKey,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  barRef: React.RefObject<HTMLDivElement | null>;
  onOverlayOpenChange: (open: boolean) => void;
  singleCell?: boolean;
  tableNodeKey: NodeKey;
}) {
  const editor = useEditor();
  const {
    canMergeSelection,
    canSubdivideSelection,
    canUnmergeSelection,
    element,
    gridLocked,
    lockState,
  } = useEditorSelector(
    (innerEditor) => {
      const nextElement =
        innerEditor.read.nodes.get(tableNodeKey, { type: TablePlugin })?.[0] ??
        null;
      const authored = innerEditor.plugin(AuthoredPlugin);
      const tableRead = innerEditor.plugin(TablePlugin).read;

      return {
        canMergeSelection: singleCell ? false : tableRead.canMerge(),
        canSubdivideSelection: singleCell
          ? tableRead.canSplit({ columns: 2 })
          : false,
        canUnmergeSelection: tableRead.canSplit(),
        element: nextElement,
        gridLocked: Boolean(
          nextElement &&
          authored.installed &&
          authored.read.gridLocked(nextElement)
        ),
        lockState: readTableLockState(innerEditor, nextElement),
      };
    },
    {
      dependsOn: [
        'structure',
        'properties',
        'selection',
        'authored',
        'readOnly',
      ],
      equalityFn: (left, right) =>
        left.gridLocked === right.gridLocked &&
        left.canMergeSelection === right.canMergeSelection &&
        left.canUnmergeSelection === right.canUnmergeSelection &&
        left.canSubdivideSelection === right.canSubdivideSelection &&
        tableLockStateEqual(left.lockState, right.lockState) &&
        sameTableSummary(left.element, right.element),
    }
  );
  const canMerge =
    !singleCell && canMergeSelection && !lockState.selectionContentLocked;
  const canUnmerge = canUnmergeSelection && !lockState.unmergeLocked;
  const canSplitRows =
    singleCell && canSubdivideSelection && !lockState.splitCellRowsLocked;
  const canSplitColumns =
    singleCell && canSubdivideSelection && !lockState.splitCellColumnsLocked;
  const canSplitCell = canSplitRows || canSplitColumns;
  const canFormatCell = !gridLocked && !lockState.cellFormatLocked;
  const canInsertRowBefore = !lockState.rowInsertBeforeLocked;
  const canInsertRowAfter = !lockState.rowInsertAfterLocked;
  const canDeleteRow = !lockState.rowDeleteLocked;
  const canInsertColBefore = !lockState.columnInsertBeforeLocked;
  const canInsertColAfter = !lockState.columnInsertAfterLocked;
  const canDeleteCol = !lockState.columnDeleteLocked;
  const canDeleteTable = !lockState.tableContainsLocked;

  const [tableRtl, setTableRtl] = React.useState(() => {
    const dom = editor.api.dom.resolveDOMNode(tableNodeKey);
    const dir = dom?.closest('[dir]')?.getAttribute('dir');

    return dir === 'rtl';
  });

  React.useEffect(() => {
    const dom = editor.api.dom.resolveDOMNode(tableNodeKey);

    if (!dom) return undefined;

    const frameId = globalThis.requestAnimationFrame(() => {
      const nextRtl = isElementRtl(dom);

      setTableRtl((prev) => (prev === nextRtl ? prev : nextRtl));
    });

    return () => {
      globalThis.cancelAnimationFrame(frameId);
    };
  }, [editor, tableNodeKey]);

  if (!element) return null;

  const runSingleCellAction = (action: () => void) => {
    if ((editor.plugin(TablePlugin).read.selection()?.cells.length ?? 0) > 1) {
      return;
    }
    action();
    editor.api.dom.focus();
  };

  return (
    <FloatingPopoverContent
      className="w-auto border-0 bg-transparent p-0 shadow-none ring-0"
      onInitialFocus={(e) => {
        e.preventDefault();
      }}
      contentEditable={false}
      {...props}
    >
      <Toolbar
        ref={barRef}
        className="no-scrollbar flex w-auto max-w-[80vw] flex-row overflow-x-auto rounded-md border bg-popover p-1 shadow-md print:hidden"
        contentEditable={false}
        onOverlayOpenChange={onOverlayOpenChange}
      >
        {!singleCell && !lockState.selectionContentLocked && (
          <TableMultiCellFormattingGroup />
        )}
        <ToolbarGroup>
          {canFormatCell && (
            <ColorDropdownMenu tooltip="Background color">
              <PaintBucketIcon />
            </ColorDropdownMenu>
          )}
          {canMerge && (
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.merge();
                editor.api.dom.focus();
              }}
              tooltip="Merge cells"
            >
              <CombineIcon />
            </ToolbarButton>
          )}
          {canUnmerge && (
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.split();
                editor.api.dom.focus();
              }}
              tooltip="Unmerge cells"
            >
              <UngroupIcon />
            </ToolbarButton>
          )}
          {canSplitCell && (
            <TableSplitCellDropdownMenu
              columnsLocked={!canSplitColumns}
              rowsLocked={!canSplitRows}
            />
          )}

          {canFormatCell && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger>
                <ToolbarButton tooltip="Cell borders">
                  <Grid2X2Icon />
                </ToolbarButton>
              </DropdownMenuTrigger>

              <DropdownMenuPortal>
                <TableBordersDropdownMenuContent
                  element={element}
                  lockState={lockState}
                />
              </DropdownMenuPortal>
            </DropdownMenu>
          )}

          {canFormatCell && <TableVerticalAlignDropdownMenu />}

          {!singleCell && !lockState.selectionContentLocked && (
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.clearCells();
                editor.api.dom.focus();
              }}
              tooltip="Clear cells"
            >
              <EraserIcon />
            </ToolbarButton>
          )}

          {singleCell && canDeleteTable && (
            <ToolbarGroup>
              <ToolbarButton
                onClick={() => {
                  runSingleCellAction(() => {
                    editor.plugin(TablePlugin).update.remove({ at: element });
                  });
                }}
                tooltip="Delete table"
              >
                <Trash2Icon />
              </ToolbarButton>
            </ToolbarGroup>
          )}
        </ToolbarGroup>

        {singleCell &&
          (canInsertRowBefore || canInsertRowAfter || canDeleteRow) && (
            <ToolbarGroup>
              {canInsertRowBefore && (
                <ToolbarButton
                  onClick={() => {
                    runSingleCellAction(() => {
                      editor
                        .plugin(TablePlugin)
                        .update.insertRow({ before: true });
                    });
                  }}
                  tooltip="Insert row before"
                >
                  <ArrowUp />
                </ToolbarButton>
              )}
              {canInsertRowAfter && (
                <ToolbarButton
                  onClick={() => {
                    runSingleCellAction(() => {
                      editor.plugin(TablePlugin).update.insertRow();
                    });
                  }}
                  tooltip="Insert row after"
                >
                  <ArrowDown />
                </ToolbarButton>
              )}
              {canDeleteRow && (
                <ToolbarButton
                  onClick={() => {
                    runSingleCellAction(() => {
                      editor.plugin(TablePlugin).update.removeRow();
                    });
                  }}
                  tooltip="Delete row"
                >
                  <XIcon />
                </ToolbarButton>
              )}
            </ToolbarGroup>
          )}

        {singleCell &&
          (canInsertColBefore || canInsertColAfter || canDeleteCol) && (
            <ToolbarGroup>
              {canInsertColBefore && (
                <ToolbarButton
                  onClick={() => {
                    runSingleCellAction(() => {
                      editor
                        .plugin(TablePlugin)
                        .update.insertColumn({ before: true });
                    });
                  }}
                  tooltip="Insert column before"
                >
                  {tableRtl ? <ArrowRight /> : <ArrowLeft />}
                </ToolbarButton>
              )}
              {canInsertColAfter && (
                <ToolbarButton
                  onClick={() => {
                    runSingleCellAction(() => {
                      editor.plugin(TablePlugin).update.insertColumn();
                    });
                  }}
                  tooltip="Insert column after"
                >
                  {tableRtl ? <ArrowLeft /> : <ArrowRight />}
                </ToolbarButton>
              )}
              {canDeleteCol && (
                <ToolbarButton
                  onClick={() => {
                    runSingleCellAction(() => {
                      editor.plugin(TablePlugin).update.removeColumn();
                    });
                  }}
                  tooltip="Delete column"
                >
                  <XIcon />
                </ToolbarButton>
              )}
            </ToolbarGroup>
          )}

        <ToolbarGroup>
          <TableOptionsDropdownMenu
            element={element}
            gridLocked={gridLocked || lockState.tableLocked}
          />
        </ToolbarGroup>
      </Toolbar>
    </FloatingPopoverContent>
  );
}

const SPLIT_CELL_MAX = 10;

const stopMenuKeyDown = (event: React.KeyboardEvent) => {
  if (event.key !== 'Escape') {
    event.stopPropagation();
  }
};

export function TableSplitCellPicker({
  columnsLocked = false,
  onSplit,
  rowsLocked = false,
}: {
  columnsLocked?: boolean;
  onSplit: () => void;
  rowsLocked?: boolean;
}) {
  const editor = useEditor();
  const [rows, setRows] = React.useState(columnsLocked && !rowsLocked ? 2 : 1);
  const [columns, setColumns] = React.useState(columnsLocked ? 1 : 2);
  const effectiveRows = rowsLocked ? 1 : rows;
  const effectiveColumns = columnsLocked ? 1 : columns;

  const applySplit = (nextRows: number, nextColumns: number) => {
    if (editor.read.view.isReadOnly()) return;
    if (nextRows <= 1 && nextColumns <= 1) return;

    editor.plugin(TablePlugin).update.split({
      columns: nextColumns,
      rows: nextRows,
    });
    onSplit();
    editor.api.dom.focus();
  };

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuItem
          disabled={columnsLocked}
          onSelect={() => applySplit(1, 2)}
        >
          2 columns
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={rowsLocked}
          onSelect={() => applySplit(2, 1)}
        >
          2 rows
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={rowsLocked || columnsLocked}
          onSelect={() => applySplit(2, 2)}
        >
          2 × 2
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <div
        aria-label="Custom split dimensions"
        className="flex flex-col gap-2 p-2 [@media(pointer:coarse)]:gap-4"
        role="group"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">Rows</span>
          <div className="flex items-center gap-1">
            <Button
              aria-label="Decrease rows"
              className="extend-touch-target"
              disabled={rowsLocked || effectiveRows <= 1}
              size="icon-xs"
              type="button"
              variant="outline"
              onClick={() => setRows((value) => Math.max(1, value - 1))}
              onKeyDown={stopMenuKeyDown}
            >
              <MinusIcon />
            </Button>
            <span
              aria-live="polite"
              className="w-5 text-center text-xs tabular-nums"
              data-slot="table-split-rows"
            >
              {effectiveRows}
            </span>
            <Button
              aria-label="Increase rows"
              className="extend-touch-target"
              disabled={rowsLocked || effectiveRows >= SPLIT_CELL_MAX}
              size="icon-xs"
              type="button"
              variant="outline"
              onClick={() =>
                setRows((value) => Math.min(SPLIT_CELL_MAX, value + 1))
              }
              onKeyDown={stopMenuKeyDown}
            >
              <PlusIcon />
            </Button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">Columns</span>
          <div className="flex items-center gap-1">
            <Button
              aria-label="Decrease columns"
              className="extend-touch-target"
              disabled={columnsLocked || effectiveColumns <= 1}
              size="icon-xs"
              type="button"
              variant="outline"
              onClick={() => setColumns((value) => Math.max(1, value - 1))}
              onKeyDown={stopMenuKeyDown}
            >
              <MinusIcon />
            </Button>
            <span
              aria-live="polite"
              className="w-5 text-center text-xs tabular-nums"
              data-slot="table-split-columns"
            >
              {effectiveColumns}
            </span>
            <Button
              aria-label="Increase columns"
              className="extend-touch-target"
              disabled={columnsLocked || effectiveColumns >= SPLIT_CELL_MAX}
              size="icon-xs"
              type="button"
              variant="outline"
              onClick={() =>
                setColumns((value) => Math.min(SPLIT_CELL_MAX, value + 1))
              }
              onKeyDown={stopMenuKeyDown}
            >
              <PlusIcon />
            </Button>
          </div>
        </div>
        <Button
          className="h-7 w-full text-xs"
          disabled={effectiveRows === 1 && effectiveColumns === 1}
          size="sm"
          type="button"
          onClick={() => applySplit(effectiveRows, effectiveColumns)}
          onKeyDown={stopMenuKeyDown}
        >
          Split cell
        </Button>
      </div>
    </>
  );
}

function TableSplitCellDropdownMenu({
  columnsLocked,
  rowsLocked,
}: {
  columnsLocked: boolean;
  rowsLocked: boolean;
}) {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger>
        <ToolbarButton tooltip="Split cell" isDropdown>
          <SquareSplitHorizontalIcon />
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          align="start"
          className="w-[180px]"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
        >
          <TableSplitCellPicker
            columnsLocked={columnsLocked}
            rowsLocked={rowsLocked}
            onSplit={() => setOpen(false)}
          />
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

const VERTICAL_ALIGN_ITEMS = [
  { icon: <ArrowUpToLineIcon />, label: 'Top', value: 'top' },
  {
    icon: <AlignVerticalJustifyCenterIcon />,
    label: 'Middle',
    value: 'middle',
  },
  { icon: <ArrowDownToLineIcon />, label: 'Bottom', value: 'bottom' },
] as const;

function TableVerticalAlignDropdownMenu() {
  const editor = useEditor();
  const verticalAlign = useEditorSelector(
    (innerEditor) => {
      const cells =
        innerEditor.plugin(TablePlugin).read.selection()?.cells ?? [];
      const first = cells[0]?.[0].verticalAlign ?? 'top';

      return cells.every(([cell]) => (cell.verticalAlign ?? 'top') === first)
        ? first
        : null;
    },
    { dependsOn: ['selection', 'properties', 'structure'] }
  );
  const current =
    VERTICAL_ALIGN_ITEMS.find((item) => item.value === verticalAlign) ??
    VERTICAL_ALIGN_ITEMS[0];

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton tooltip="Vertical align" isDropdown>
          {current.icon}
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          align="start"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
        >
          <DropdownMenuRadioGroup
            value={verticalAlign ?? ''}
            onValueChange={(nextValue) => {
              const match = VERTICAL_ALIGN_ITEMS.find(
                (item) => item.value === nextValue
              );

              if (match) {
                editor
                  .plugin(TablePlugin)
                  .update.setCellVerticalAlign({ verticalAlign: match.value });
              }
            }}
          >
            {VERTICAL_ALIGN_ITEMS.map((item) => (
              <DropdownMenuRadioItem key={item.value} value={item.value}>
                {item.icon}
                {item.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

const BORDER_STYLE_ITEMS = [
  { label: 'Grid', value: 'grid' },
  { label: 'Horizontal lines', value: 'horizontal' },
  { label: 'Borderless', value: 'none' },
] as const;

const LAYOUT_ITEMS = [
  { label: 'Default', value: 'default' },
  { label: 'Wide', value: 'wide' },
  { label: 'Full width', value: 'full' },
] as const;

function TableOptionsDropdownMenu({
  element,
  gridLocked,
}: {
  element: TableElementNode | null;
  gridLocked: boolean;
}) {
  const editor = useEditor();
  const dataTools = React.useContext(TableDataToolsContext);
  const [copied, setCopied] = React.useState<'csv' | 'markdown' | null>(null);
  const copiedTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  React.useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    []
  );

  if (!element) return null;

  const copy = (format: 'csv' | 'markdown') => {
    const text = editor
      .plugin(TablePlugin)
      .read.serialize({ at: element, format });

    if (text === null || !navigator.clipboard) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(format);
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => {
          copiedTimerRef.current = null;
          setCopied(null);
        }, 1500);
      })
      .catch(() => {});
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton
          tooltip={copied ? 'Copied!' : 'Table options'}
          isDropdown
        >
          {copied ? <CheckIcon /> : <SlidersHorizontalIcon />}
        </ToolbarButton>
      </DropdownMenuTrigger>
      <DropdownMenuPortal>
        <DropdownMenuContent
          className="min-w-[210px]"
          align="end"
          onFinalFocus={(event) => {
            event.preventDefault();
            editor.api.dom.focus();
          }}
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>Borders</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={element.borderStyle ?? 'grid'}
              onValueChange={(nextValue) => {
                const match = BORDER_STYLE_ITEMS.find(
                  (item) => item.value === nextValue
                );

                if (match) {
                  editor
                    .plugin(TablePlugin)
                    .update.setStyle({ at: element, borderStyle: match.value });
                }
              }}
            >
              {BORDER_STYLE_ITEMS.map((item) => (
                <DropdownMenuRadioItem
                  key={item.value}
                  disabled={gridLocked}
                  value={item.value}
                >
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Display</DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              checked={element.striped === true}
              disabled={gridLocked}
              onCheckedChange={() => {
                editor
                  .plugin(TablePlugin)
                  .update.setStyle({ at: element, striped: !element.striped });
              }}
            >
              Alternating rows
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={element.density === 'compact'}
              disabled={gridLocked}
              onCheckedChange={() => {
                editor.plugin(TablePlugin).update.setStyle({
                  at: element,
                  density:
                    element.density === 'compact' ? 'comfortable' : 'compact',
                });
              }}
            >
              Compact density
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={element.stickyHeader === true}
              disabled={gridLocked}
              onCheckedChange={() => {
                editor.plugin(TablePlugin).update.setStyle({
                  at: element,
                  stickyHeader: !element.stickyHeader,
                });
              }}
            >
              Sticky header
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={element.stickyColumn === true}
              disabled={gridLocked}
              onCheckedChange={() => {
                editor.plugin(TablePlugin).update.setStyle({
                  at: element,
                  stickyColumn: !element.stickyColumn,
                });
              }}
            >
              Freeze first column
            </DropdownMenuCheckboxItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Width</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={element.layout ?? 'default'}
              onValueChange={(nextValue) => {
                const match = LAYOUT_ITEMS.find(
                  (item) => item.value === nextValue
                );

                if (match) {
                  editor
                    .plugin(TablePlugin)
                    .update.setStyle({ at: element, layout: match.value });
                }
              }}
            >
              {LAYOUT_ITEMS.map((item) => (
                <DropdownMenuRadioItem
                  key={item.value}
                  disabled={gridLocked}
                  value={item.value}
                >
                  {item.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={gridLocked}
              onSelect={() => {
                editor
                  .plugin(TablePlugin)
                  .update.distributeColumns({ at: element, width: null });
              }}
            >
              <Columns3Icon />
              Distribute columns
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => copy('markdown')}>
              {copied === 'markdown' ? <CheckIcon /> : <ClipboardCopyIcon />}
              {copied === 'markdown' ? 'Copied!' : 'Copy as Markdown'}
            </DropdownMenuItem>
            {dataTools.csv && (
              <DropdownMenuItem onSelect={() => copy('csv')}>
                {copied === 'csv' ? <CheckIcon /> : <ClipboardCopyIcon />}
                {copied === 'csv' ? 'Copied!' : 'Copy as CSV'}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenuPortal>
    </DropdownMenu>
  );
}

function TableBordersDropdownMenuContent({
  element,
  lockState,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent> & {
  element: TableElementNode;
  lockState: TableLockState;
}) {
  const editor = useEditor();
  const rtl = isElementRtl(editor.api.dom.resolveDOMNode(element));
  const left = rtl ? 'right' : 'left';
  const right = rtl ? 'left' : 'right';
  const borderStates = useEditorSelector(
    (innerEditor) => innerEditor.plugin(TablePlugin).read.borders(),
    {
      dependsOn: ['structure', 'properties', 'selection'],
      equalityFn: (a, b) =>
        a === b ||
        (a != null &&
          b != null &&
          a.top === b.top &&
          a.bottom === b.bottom &&
          a.left === b.left &&
          a.right === b.right &&
          a.outer === b.outer &&
          a.none === b.none),
    }
  );

  if (!borderStates) return null;

  return (
    <DropdownMenuContent
      className="min-w-[220px]"
      onFinalFocus={(e) => {
        e.preventDefault();
        editor.api.dom.focus();
      }}
      align="start"
      side={rtl ? 'left' : 'right'}
      sideOffset={0}
      {...props}
    >
      <DropdownMenuGroup>
        <DropdownMenuCheckboxItem
          checked={borderStates.top === true}
          disabled={lockState.borderTopLocked}
          onCheckedChange={() => {
            editor.plugin(TablePlugin).update.toggleBorders({ border: 'top' });
          }}
        >
          <BorderIcon side="top" />
          <div>Top Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates[right] === true}
          disabled={
            right === 'left'
              ? lockState.borderLeftLocked
              : lockState.borderRightLocked
          }
          onCheckedChange={() => {
            editor.plugin(TablePlugin).update.toggleBorders({ border: right });
          }}
        >
          <BorderIcon side="right" />
          <div>Right Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates.bottom === true}
          disabled={lockState.borderBottomLocked}
          onCheckedChange={() => {
            editor
              .plugin(TablePlugin)
              .update.toggleBorders({ border: 'bottom' });
          }}
        >
          <BorderIcon side="bottom" />
          <div>Bottom Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates[left] === true}
          disabled={
            left === 'left'
              ? lockState.borderLeftLocked
              : lockState.borderRightLocked
          }
          onCheckedChange={() => {
            editor.plugin(TablePlugin).update.toggleBorders({ border: left });
          }}
        >
          <BorderIcon side="left" />
          <div>Left Border</div>
        </DropdownMenuCheckboxItem>
      </DropdownMenuGroup>

      <DropdownMenuGroup>
        <DropdownMenuCheckboxItem
          checked={borderStates.none === true}
          disabled={lockState.borderNoneLocked}
          onCheckedChange={() => {
            editor.plugin(TablePlugin).update.toggleBorders({ border: 'none' });
          }}
        >
          <BorderIcon side="none" />
          <div>No Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates.outer === true}
          disabled={lockState.borderOuterLocked}
          onCheckedChange={() => {
            editor
              .plugin(TablePlugin)
              .update.toggleBorders({ border: 'outer' });
          }}
        >
          <BorderIcon side="outer" />
          <div>Outside Borders</div>
        </DropdownMenuCheckboxItem>
      </DropdownMenuGroup>
    </DropdownMenuContent>
  );
}

function ColorDropdownMenu({
  children,
  tooltip,
}: {
  children: React.ReactNode;
  tooltip: string;
}) {
  const [open, setOpen] = React.useState(false);

  const editor = useEditor();

  const onUpdateColor = React.useCallback(
    (color: string) => {
      setOpen(false);
      editor.plugin(TablePlugin).update.setCellBackground({ color });
    },
    [editor]
  );

  const onClearColor = React.useCallback(() => {
    setOpen(false);
    editor.plugin(TablePlugin).update.setCellBackground({ color: null });
  }, [editor]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger>
        <ToolbarButton tooltip={tooltip}>{children}</ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        onFinalFocus={(event) => {
          event.preventDefault();
          editor.api.dom.focus();
        }}
      >
        <ToolbarMenuGroup label="Colors">
          <ColorDropdownMenuItems
            className="px-2"
            colors={DEFAULT_BACKGROUND_COLORS}
            updateColor={onUpdateColor}
          />
        </ToolbarMenuGroup>
        <DropdownMenuGroup>
          <DropdownMenuItem className="p-2" onClick={onClearColor}>
            <EraserIcon />
            <span>Clear</span>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ROW_DRAG_HANDLE_ICON = <GripVertical />;
const ROW_NO_CONTROLS_CLASS =
  'group/row [&[style*="--tableRowMinHeight"]]:h-(--tableRowMinHeight) [&:hover>td>.editor-row-drag-handle]:opacity-100 data-[table-resizing=true]:[&>td>.editor-row-drag-handle]:opacity-0 data-editor-dragging:opacity-50';
const ROW_DRAG_HANDLE_CLASS = cn(
  buttonVariants({ variant: 'outline' }),
  '-translate-y-1/2 absolute top-1/2 start-0 h-6 w-4 overflow-hidden p-0 text-muted-foreground has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0 cursor-grab active:cursor-grabbing editor-row-drag-handle opacity-0 transition-[opacity,background-color,border-color,color] duration-100 focus-visible:opacity-100 group-data-[editor-selected]/row:[@media(hover:none)]:opacity-100',
  'aria-expanded:border-editor-primary! aria-expanded:bg-editor-primary! aria-expanded:text-primary-foreground! aria-expanded:opacity-100 aria-expanded:hover:bg-editor-primary! aria-expanded:hover:text-primary-foreground!',
  'data-[table-row-selected=true]:border-editor-primary! data-[table-row-selected=true]:bg-editor-primary! data-[table-row-selected=true]:text-primary-foreground! data-[table-row-selected=true]:opacity-100 data-[table-row-selected=true]:hover:bg-editor-primary! data-[table-row-selected=true]:hover:text-primary-foreground!',
  'group-data-[table-row-selected=true]/row:border-editor-primary! group-data-[table-row-selected=true]/row:bg-editor-primary! group-data-[table-row-selected=true]/row:text-primary-foreground! group-data-[table-row-selected=true]/row:opacity-100 group-data-[table-row-selected=true]/row:hover:bg-editor-primary! group-data-[table-row-selected=true]/row:hover:text-primary-foreground!'
);

const CELL_SELECTION_OUTLINE_CLASS =
  "data-[table-cell-selected=true]:before:z-10 data-[table-cell-selected=true]:before:bg-editor-primary/8 data-[table-cell-selection-edges]:after:pointer-events-none data-[table-cell-selection-edges]:after:absolute data-[table-cell-selection-edges]:after:inset-0 data-[table-cell-selection-edges]:after:z-25 data-[table-cell-selection-edges]:after:box-border data-[table-cell-selection-edges]:after:border-editor-primary data-[table-cell-selection-edges]:after:content-[''] data-[table-cell-selection-edges~=top]:after:border-t-2 data-[table-cell-selection-edges~=bottom]:after:border-b-2 data-[table-cell-selection-edges~=start]:after:border-s-2 data-[table-cell-selection-edges~=end]:after:border-e-2";
const CELL_STANDARD_EDGE_NO_CONTROLS =
  'group-first/row:before:border-t group-first/row:before:border-t-border first:before:border-s first:before:border-s-border';

type RowMenuState = {
  canClear: boolean;
  canColor: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  canHeader: boolean;
  canInsert: boolean;
  canPinHeader: boolean;
  isHeader: boolean;
  isHeaderPinned: boolean;
  next: boolean;
  previous: boolean;
  rtl: boolean;
};

function RowDragHandle({
  element,
  forceVisible = false,
  onMenuOpenChange,
  rowSelected = false,
}: {
  element: EditorElementProps<typeof TableRowPlugin>['element'];
  forceVisible?: boolean;
  onMenuOpenChange: (open: boolean) => void;
  rowSelected?: boolean;
}) {
  const editor = useEditor();
  const [menuState, setMenuState] = React.useState<RowMenuState | null>(null);
  const open = menuState !== null;

  React.useEffect(() => {
    if (!open) return undefined;
    onMenuOpenChange(true);

    return () => {
      onMenuOpenChange(false);
    };
  }, [onMenuOpenChange, open]);

  const openMenu = (target: HTMLElement) => {
    const key = editor.key(element);
    const lock = editor.plugin(BaseLockPlugin);
    const locked = Boolean(lock.installed && lock.read.containsLocked(key));
    const authored = editor.plugin(AuthoredPlugin);
    const authoredView = authored.installed ? authored.read.view() : null;
    const authoredPreview = authoredView !== null && 'preview' in authoredView;
    const suggesting =
      authoredView !== null &&
      'intent' in authoredView &&
      authoredView.intent === 'propose';
    const parentTable = editor.read.nodes.above({
      at: element,
      type: TablePlugin,
    })?.[0];
    const gridLocked = Boolean(
      parentTable && authored.installed && authored.read.gridLocked(parentTable)
    );
    const admits = (to: 'next' | 'previous') =>
      !locked && editor.read.transfer.check({ nodes: [key], to }).admitted;
    const canMutateRow = !locked && !gridLocked && !authoredPreview;
    const tableRead = editor.plugin(TablePlugin).read;
    const rowIndex = editor.read.nodes.path(element)?.at(-1);
    let hasSpans = false;
    let hasCrossingRowSpan = false;

    if (parentTable && rowIndex !== undefined) {
      for (const row of parentTable.children) {
        if (!ElementApi.isElement(row)) continue;
        for (const cell of row.children) {
          if (!ElementApi.isElement(cell)) continue;
          const info = tableRead.cell({ at: editor.key(cell) });

          if (!info) continue;
          if (info.colSpan > 1 || info.rowSpan > 1) hasSpans = true;
          if (
            (info.row < rowIndex && info.row + info.rowSpan - 1 >= rowIndex) ||
            (info.row === rowIndex && info.rowSpan > 1)
          ) {
            hasCrossingRowSpan = true;
          }
        }
      }
    }
    const headerState = tableRead.header({ at: element, scope: 'row' });
    const safeLeadingHeaderCount = parentTable
      ? countSafeLeadingHeaderRows(parentTable.children)
      : 0;
    const isLeadingHeader =
      parentTable !== undefined &&
      rowIndex !== undefined &&
      rowIndex < safeLeadingHeaderCount &&
      safeLeadingHeaderCount < parentTable.children.length;

    if (!authoredPreview) {
      editor.plugin(TablePlugin).update.select({ at: element, scope: 'row' });
    }
    setMenuState({
      canClear: !locked && !authoredPreview,
      canColor: canMutateRow,
      canDelete: canMutateRow,
      canDuplicate:
        canMutateRow && !hasCrossingRowSpan && !(suggesting && hasSpans),
      canHeader: canMutateRow && headerState !== null,
      canInsert: canMutateRow,
      canPinHeader: canMutateRow && isLeadingHeader,
      isHeader: headerState === true,
      isHeaderPinned: parentTable?.stickyHeader === true,
      next: admits('next'),
      previous: admits('previous'),
      rtl: isElementRtl(target),
    });
  };
  const move = (to: 'next' | 'previous', announce: string) => {
    editor.api.transfer.move({
      announce,
      nodes: [editor.key(element)],
      to,
    });
  };

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Drag row or open row actions"
        className={
          forceVisible
            ? `${ROW_DRAG_HANDLE_CLASS} opacity-100`
            : ROW_DRAG_HANDLE_CLASS
        }
        data-editor-keep-selection-visible=""
        data-table-row-selected={rowSelected ? 'true' : undefined}
        draggable
        type="button"
        onClick={(event) => {
          openMenu(event.currentTarget);
        }}
        onDragStart={(event) => {
          const authored = editor.plugin(AuthoredPlugin);
          const authoredView = authored.installed ? authored.read.view() : null;

          if (authoredView !== null && 'preview' in authoredView) {
            event.preventDefault();
            return;
          }
          startBlockDrag(editor, event, element);
        }}
      >
        {ROW_DRAG_HANDLE_ICON}
      </button>
      {menuState && (
        <DropdownMenu
          modal={false}
          open={true}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setMenuState(null);
          }}
        >
          <DropdownMenuTrigger tabIndex={-1}>
            <span
              aria-hidden
              className="pointer-events-none absolute start-0 top-1/2 h-6 w-4 -translate-y-1/2"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="center"
            data-editor-keep-selection-visible=""
            side={menuState.rtl ? 'right' : 'left'}
            onFinalFocus={(event) => {
              event.preventDefault();
              editor.api.dom.focus();
            }}
          >
            <DropdownMenuItem
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => {
                editor
                  .plugin(TablePlugin)
                  .update.select({ at: element, scope: 'row' });
              }}
            >
              <Rows3Icon />
              Select row
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!menuState.canInsert}
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => {
                editor
                  .plugin(TablePlugin)
                  .update.insertRow({ at: element, before: true });
              }}
            >
              <ArrowUpToLineIcon />
              Insert row above
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!menuState.canInsert}
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => {
                editor.plugin(TablePlugin).update.insertRow({ at: element });
              }}
            >
              <ArrowDownToLineIcon />
              Insert row below
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!menuState.canDuplicate}
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => {
                editor.plugin(TablePlugin).update.duplicateRow({ at: element });
              }}
            >
              <CopyIcon />
              Duplicate row
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!menuState.previous}
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => move('previous', 'Moved up')}
            >
              <ArrowUp />
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!menuState.next}
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => move('next', 'Moved down')}
            >
              <ArrowDown />
              Move down
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={menuState.isHeader}
              disabled={!menuState.canHeader}
              onCheckedChange={() => {
                editor
                  .plugin(TablePlugin)
                  .update.toggleHeader({ at: element, scope: 'row' });
              }}
            >
              <TableIcon />
              Header row
            </DropdownMenuCheckboxItem>
            {menuState.canPinHeader && (
              <DropdownMenuCheckboxItem
                checked={menuState.isHeaderPinned}
                onCheckedChange={() => {
                  editor.plugin(TablePlugin).update.setStyle({
                    at: element,
                    stickyHeader: !menuState.isHeaderPinned,
                  });
                }}
              >
                <PinIcon />
                Repeat header on pages
              </DropdownMenuCheckboxItem>
            )}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={!menuState.canColor}>
                <PaintBucketIcon />
                Background color
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <ToolbarMenuGroup label="Colors">
                  <ColorDropdownMenuItems
                    className="px-2"
                    colors={DEFAULT_BACKGROUND_COLORS}
                    updateColor={(color) => {
                      editor
                        .plugin(TablePlugin)
                        .update.setCellBackground({ at: element, color });
                      setMenuState(null);
                    }}
                  />
                </ToolbarMenuGroup>
                <DropdownMenuItem
                  onSelect={() => {
                    editor
                      .plugin(TablePlugin)
                      .update.setCellBackground({ at: element, color: null });
                  }}
                >
                  <EraserIcon />
                  Clear
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem
              disabled={!menuState.canClear}
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => {
                editor.plugin(TablePlugin).update.clearCells({ at: element });
              }}
            >
              <EraserIcon />
              Clear contents
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!menuState.canDelete}
              finalFocus={() => editor.api.dom.focus()}
              onSelect={() => {
                editor.plugin(TablePlugin).update.removeRow({ at: element });
              }}
            >
              <Trash2Icon />
              Delete row
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}

const CELL_PASSIVE_BASE_CLASS = `relative box-border h-full min-w-0 overflow-hidden border-none px-2 py-2 md:px-3 wrap-break-word before:pointer-events-none before:inset-0 before:size-full before:absolute before:box-border before:select-none before:content-[''] group-data-[editor-page-break-start=true]/row:before:border-t group-data-[editor-page-break-start=true]/row:before:border-t-border ${CELL_SELECTION_OUTLINE_CLASS}`;
const CELL_PASSIVE_NORMAL_CLASS = `${CELL_PASSIVE_BASE_CLASS} align-top bg-background before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;
const CELL_PASSIVE_HEADER_CLASS = `${CELL_PASSIVE_BASE_CLASS} align-top bg-muted/50 text-start font-medium *:m-0 before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;

const TABLE_PASSIVE_CONTAINER_BASE_CLASS =
  'overflow-x-auto -ms-4 pe-0 pt-5 pb-7 md:pe-7 data-[table-density=compact]:[&_:is(td,th)]:px-2.5 data-[table-density=compact]:[&_:is(td,th)]:py-1 data-[table-density=compact]:[&_:is(td,th)]:text-[13px] data-[table-striped=true]:[&_tbody_tr:not([data-editor-page-gap-row=true]):nth-child(even)_td:not([style*="--cellBackground"])]:bg-muted/30 data-[table-sticky-header=true]:max-h-[480px] data-[table-sticky-header=true]:overflow-y-auto data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:max-h-none data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:overflow-y-visible data-[table-sticky-header=true]:print:max-h-none data-[table-sticky-header=true]:print:overflow-y-visible data-[table-sticky-header=true]:[&_th]:sticky data-[table-sticky-header=true]:[&_th]:top-0 data-[table-sticky-header=true]:[&_th]:z-30 data-[table-sticky-header=true]:[&_th]:bg-muted data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_th]:static data-[table-sticky-header=true]:print:[&_th]:static data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:sticky data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:start-0 data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:z-25 data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:shadow-[inset_-1px_0_0_var(--border)] data-[table-sticky-column=true]:rtl:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:shadow-[inset_1px_0_0_var(--border)] data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>td:first-child:not([style*="--cellBackground"])]:bg-background data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>th:first-child:not([style*="--cellBackground"])]:bg-muted data-[table-border-style=none]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-border/40 data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-dashed data-[table-border-style=horizontal]:[&_:is(td,th)]:before:border-x-transparent data-[table-border-style=outer]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=outer]:[&_table]:border data-[table-border-style=outer]:[&_table]:border-border data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node-key]]:before:z-10 data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node-key]]:before:bg-(--node-selection-tint) data-[editor-selection-mode~=node]:[&_:is(td,th)[data-editor-node-key]]:before:z-10 data-[editor-selection-mode~=node]:[&_:is(td,th)[data-editor-node-key]]:before:bg-(--node-selection-tint) data-[table-expanded-selection=true]:[&_*::selection]:bg-transparent data-[multi-row-selection=true]:[&_.editor-row-drag-handle:not([aria-expanded=true])]:hidden';

const TABLE_PASSIVE_WRAPPER_CLASS =
  'group/table relative w-full ps-4 [&:active:not(:has([data-table-resize-handle]:active))_[data-table-resize-handle]]:cursor-text [&:is(:hover,[data-table-hovered])_[data-table-extend-bar]]:opacity-100 [&:is(:hover,[data-table-hovered])_[data-table-overlay]_:is([data-table-column-handle],[data-table-insert-line])]:opacity-100';

export function TableElement(
  props: EditorElementProps<typeof TablePlugin> & {
    afterTable?: React.ReactNode;
    beforeTable?: React.ReactNode;
    className?: string;
    /** Minimum table width in px so narrow viewports scroll instead of crushing columns. */
    tableMinWidth?: number;
  }
) {
  const {
    borderStyle,
    children: tableRows,
    density,
    layout,
    marginLeft,
    stickyColumn,
    stickyHeader,
    striped,
  } = props.element;
  const repeatHeaderRows =
    stickyHeader === true ? countSafeLeadingHeaderRows(tableRows) : 0;
  const pinnedHeaderCount =
    repeatHeaderRows > 0 && repeatHeaderRows < tableRows.length
      ? repeatHeaderRows
      : 0;
  const splitChildren = splitTableChildren(props.children, pinnedHeaderCount);
  const layoutClass =
    layout === 'wide'
      ? 'md:-ms-14 md:-me-10 lg:-ms-20 lg:-me-16'
      : layout === 'full'
        ? 'md:-ms-20 md:-me-16 lg:-ms-32 lg:-me-28'
        : undefined;
  const tableWrapper = (
    <div className={TABLE_PASSIVE_WRAPPER_CLASS} data-table-wrapper="true">
      <table
        ref={(tableEl) => {
          if (!tableEl) return;
          const wrapperEl = tableEl.parentElement;

          if (!(wrapperEl instanceof HTMLDivElement)) return;
          const hostEl = wrapperEl.closest<HTMLElement>(
            '[data-editor-node-key]'
          );
          const tableNodeKey =
            (hostEl?.getAttribute('data-editor-node-key') as NodeKey | null) ??
            props.editor.key(props.element);

          if (tableNodeKey) {
            if (props.editor.api.dom.resolveDOMNode(props.element) === hostEl) {
              notifyPassiveTableDomMount(props.editor, tableNodeKey);
            } else {
              queueMicrotask(() => {
                notifyPassiveTableDomMount(props.editor, tableNodeKey);
              });
            }
          }

          const tablePlugin = props.editor.plugin(TablePlugin);
          const { defaultTableWidth } = tablePlugin.store.get();
          const hasStoredWidths = Boolean(
            props.element.columnWidths?.some(
              (width) => typeof width === 'number' && width > 0
            )
          );
          const hasExistingColgroup = Boolean(
            tableEl.querySelector(
              ':scope > colgroup[data-table-passive-colgroup="true"]'
            )
          );

          if (
            !hasStoredWidths &&
            defaultTableWidth === null &&
            !hasExistingColgroup &&
            !layout
          ) {
            return;
          }
          syncPassiveTableColumnWidths(
            tableEl,
            wrapperEl,
            props.element,
            tablePlugin.api.columnWidths(props.element),
            defaultTableWidth
          );
        }}
        className={cn(
          'me-0 table h-px w-full table-fixed border-collapse',
          props.tableMinWidth !== undefined && 'min-w-(--table-min-width)'
        )}
        data-editor-repeat-header-rows={
          pinnedHeaderCount > 0 ? String(pinnedHeaderCount) : undefined
        }
        data-table-passive="true"
        style={
          props.tableMinWidth === undefined
            ? undefined
            : ({
                '--table-min-width': `${props.tableMinWidth}px`,
              } as React.CSSProperties)
        }
      >
        {splitChildren ? (
          <>
            <thead className="min-w-full print:table-header-group">
              {splitChildren.header}
            </thead>
            <tbody className="min-w-full">{splitChildren.body}</tbody>
          </>
        ) : (
          <tbody className="min-w-full">{props.children}</tbody>
        )}
      </table>
    </div>
  );

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-node-selection-highlight': 'self',
        'data-table-border-style': borderStyle,
        'data-table-density': density,
        'data-table-layout': layout,
        'data-table-sticky-column': stickyColumn === true ? 'true' : undefined,
        'data-table-sticky-header': stickyHeader === true ? 'true' : undefined,
        'data-table-striped': striped === true ? 'true' : undefined,
      }}
      className={cn(
        TABLE_PASSIVE_CONTAINER_BASE_CLASS,
        layoutClass,
        props.className
      )}
      style={marginLeft ? { paddingInlineStart: marginLeft } : undefined}
    >
      {props.beforeTable || props.afterTable ? (
        <>
          {props.beforeTable && (
            <div
              className="sticky start-0 ps-4"
              contentEditable={false}
              data-editor-root-chrome-ignore="true"
            >
              {props.beforeTable}
            </div>
          )}
          {tableWrapper}
          {props.afterTable && (
            <div
              className="sticky start-0 ps-4"
              contentEditable={false}
              data-editor-root-chrome-ignore="true"
            >
              {props.afterTable}
            </div>
          )}
        </>
      ) : (
        tableWrapper
      )}
    </EditorElement>
  );
}

const PASSIVE_TABLE_WRAPPERS = Object.freeze([
  Object.freeze({
    attrs: Object.freeze({ 'data-table-wrapper': 'true' }),
    className: TABLE_PASSIVE_WRAPPER_CLASS,
    tag: 'div' as const,
  }),
  Object.freeze({
    attrs: Object.freeze({
      'data-table-passive': 'true',
    }),
    className: 'me-0 table h-px w-full table-fixed border-collapse',
    tag: 'table' as const,
  }),
  Object.freeze({
    className: 'min-w-full',
    tag: 'tbody' as const,
  }),
]);

const PASSIVE_TABLE_DEFAULT_DOM_SPEC = Object.freeze({
  attrs: Object.freeze({
    'data-node-selection-highlight': 'self',
  }),
  className: TABLE_PASSIVE_CONTAINER_BASE_CLASS,
  tag: 'div' as const,
  wrappers: PASSIVE_TABLE_WRAPPERS,
});

TableElement.domSpec = ({
  editor,
  element,
}: {
  editor?: Editor;
  element: EditorElementProps<typeof TablePlugin>['element'];
}) => {
  if (editor) {
    schedulePassiveTableRemount(editor);
  }
  const {
    borderStyle,
    density,
    layout,
    marginLeft,
    stickyColumn,
    stickyHeader,
    striped,
  } = element;

  if (
    borderStyle === undefined &&
    density === undefined &&
    layout === undefined &&
    !marginLeft &&
    stickyColumn !== true &&
    stickyHeader !== true &&
    striped !== true
  ) {
    return PASSIVE_TABLE_DEFAULT_DOM_SPEC;
  }

  if (stickyHeader === true) {
    const repeatHeaderRows = countSafeLeadingHeaderRows(element.children);

    if (repeatHeaderRows > 0 && repeatHeaderRows < element.children.length) {
      return null;
    }
  }

  const layoutClass =
    layout === 'wide'
      ? 'md:-ms-14 md:-me-10 lg:-ms-20 lg:-me-16'
      : layout === 'full'
        ? 'md:-ms-20 md:-me-16 lg:-ms-32 lg:-me-28'
        : undefined;

  return {
    attrs: {
      'data-node-selection-highlight': 'self',
      'data-table-border-style': borderStyle,
      'data-table-density': density,
      'data-table-layout': layout,
      'data-table-sticky-column': stickyColumn === true ? 'true' : undefined,
      'data-table-sticky-header': stickyHeader === true ? 'true' : undefined,
      'data-table-striped': striped === true ? 'true' : undefined,
    },
    className: layoutClass
      ? `${TABLE_PASSIVE_CONTAINER_BASE_CLASS} ${layoutClass}`
      : TABLE_PASSIVE_CONTAINER_BASE_CLASS,
    style: marginLeft ? { paddingInlineStart: marginLeft } : undefined,
    tag: 'div',
    wrappers: PASSIVE_TABLE_WRAPPERS,
  };
};

export function TableRowElement(
  props: EditorElementProps<typeof TableRowPlugin>
) {
  const rowSize = props.element.height;

  return (
    <EditorElement
      {...props}
      as="tr"
      className={ROW_NO_CONTROLS_CLASS}
      style={
        rowSize
          ? ({ '--tableRowMinHeight': `${rowSize}px` } as React.CSSProperties)
          : undefined
      }
    >
      {props.children}
    </EditorElement>
  );
}

const PASSIVE_ROW_DOM_SPEC = Object.freeze({
  className: ROW_NO_CONTROLS_CLASS,
  tag: 'tr' as const,
});

TableRowElement.domSpec = ({
  element,
}: {
  element: EditorElementProps<typeof TableRowPlugin>['element'];
}) => {
  const rowSize = element.height;

  if (!rowSize) return PASSIVE_ROW_DOM_SPEC;

  return {
    className: ROW_NO_CONTROLS_CLASS,
    style: { '--tableRowMinHeight': `${rowSize}px` },
    tag: 'tr',
  };
};

const LOCKED_CELL_ICON_IMAGE =
  "url(\"data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='12'%20height='12'%20viewBox='0%200%2024%2024'%20fill='none'%20stroke='%23b45309'%20stroke-opacity='0.68'%20stroke-width='2.2'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Crect%20width='18'%20height='11'%20x='3'%20y='11'%20rx='2'%20ry='2'/%3E%3Cpath%20d='M7%2011V7a5%205%200%200%201%2010%200v4'/%3E%3C/svg%3E\")";

const LOCKED_CELL_ICON_CLASS =
  'pe-6 md:pe-6 bg-[length:12px_12px] bg-[position:right_4px_top_4px] rtl:bg-[position:left_4px_top_4px] bg-no-repeat';

function buildPassiveCellClassName(
  element: EditorElementProps<typeof TableCellPlugin>['element']
) {
  const isHeader = element.header === true;
  const isLocked = (element as { locked?: boolean }).locked === true;
  const { backgroundColor, borders, verticalAlign } = element;

  if (!backgroundColor && !verticalAlign && !borders && !isLocked) {
    return isHeader ? CELL_PASSIVE_HEADER_CLASS : CELL_PASSIVE_NORMAL_CLASS;
  }

  const hideBottom = borders?.bottom?.width === 0;
  const hideRight = borders?.right?.width === 0;
  const hideTop = borders?.top?.width === 0;
  const hideLeft = borders?.left?.width === 0;

  return [
    CELL_PASSIVE_BASE_CLASS,
    backgroundColor
      ? 'bg-(--cellBackground)'
      : isHeader
        ? 'bg-muted/50'
        : isLocked
          ? 'bg-amber-50/75 dark:bg-amber-950/25'
          : 'bg-background',
    isLocked && LOCKED_CELL_ICON_CLASS,
    isHeader && 'text-start font-medium *:m-0',
    verticalAlign === 'middle'
      ? 'align-middle'
      : verticalAlign === 'bottom'
        ? 'align-bottom'
        : 'align-top',
    !hideBottom &&
      (borders?.bottom
        ? 'before:border-b! before:border-b-border!'
        : 'before:border-b before:border-b-border'),
    !hideRight &&
      (borders?.right
        ? 'before:border-e! before:border-e-border!'
        : 'before:border-e before:border-e-border'),
    hideTop
      ? 'before:border-t-0!'
      : borders?.top
        ? 'before:border-t! before:border-t-border!'
        : 'group-first/row:before:border-t group-first/row:before:border-t-border',
    hideLeft
      ? 'before:border-s-0!'
      : borders?.left
        ? 'before:border-s! before:border-s-border!'
        : 'first:before:border-s first:before:border-s-border',
  ]
    .filter(Boolean)
    .join(' ');
}

export function TableCellElement(
  props: EditorElementProps<typeof TableCellPlugin> & { className?: string }
) {
  const { element } = props;
  const isHeader = element.header === true;
  const isLocked = (element as { locked?: boolean }).locked === true;
  const { backgroundColor, colSpan, rowSpan } = element;
  const baseClassName = buildPassiveCellClassName(element);

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      attributes={{
        ...props.attributes,
        ...(colSpan && colSpan > 1 ? { colSpan } : {}),
        ...(rowSpan && rowSpan > 1 ? { rowSpan } : {}),
        ...(isLocked ? { 'data-locked': 'true' } : {}),
      }}
      className={
        props.className ? cn(baseClassName, props.className) : baseClassName
      }
      style={
        backgroundColor || isLocked
          ? {
              ...(backgroundColor
                ? { '--cellBackground': backgroundColor }
                : {}),
              ...(isLocked ? { backgroundImage: LOCKED_CELL_ICON_IMAGE } : {}),
            }
          : undefined
      }
    >
      {props.children}
    </EditorElement>
  );
}

const PASSIVE_CELL_NORMAL_DOM_SPEC = Object.freeze({
  className: CELL_PASSIVE_NORMAL_CLASS,
  tag: 'td' as const,
});

const PASSIVE_CELL_HEADER_DOM_SPEC = Object.freeze({
  className: CELL_PASSIVE_HEADER_CLASS,
  tag: 'th' as const,
});

TableCellElement.domSpec = ({
  element,
}: {
  element: EditorElementProps<typeof TableCellPlugin>['element'];
}) => {
  const isHeader = element.header === true;
  const isLocked = (element as { locked?: boolean }).locked === true;
  const { backgroundColor, borders, colSpan, rowSpan, verticalAlign } = element;
  const hasColSpan = Boolean(colSpan && colSpan > 1);
  const hasRowSpan = Boolean(rowSpan && rowSpan > 1);

  if (
    !backgroundColor &&
    !verticalAlign &&
    !borders &&
    !hasColSpan &&
    !hasRowSpan &&
    !isLocked
  ) {
    return isHeader
      ? PASSIVE_CELL_HEADER_DOM_SPEC
      : PASSIVE_CELL_NORMAL_DOM_SPEC;
  }

  return {
    attrs:
      hasColSpan || hasRowSpan || isLocked
        ? {
            ...(hasColSpan ? { colSpan } : {}),
            ...(hasRowSpan ? { rowSpan } : {}),
            ...(isLocked ? { 'data-locked': 'true' } : {}),
          }
        : undefined,
    className: buildPassiveCellClassName(element),
    style:
      backgroundColor || isLocked
        ? {
            ...(backgroundColor ? { '--cellBackground': backgroundColor } : {}),
            ...(isLocked ? { backgroundImage: LOCKED_CELL_ICON_IMAGE } : {}),
          }
        : undefined,
    tag: isHeader ? 'th' : 'td',
  };
};

function syncPassiveTableColumnWidths(
  tableEl: HTMLTableElement,
  wrapperEl: HTMLDivElement,
  element: TableElementNode,
  resolvedWidths: readonly number[],
  defaultTableWidth: number | null,
  previewWidths?: ReadonlyMap<number, number>
) {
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
    wrapperEl.classList.remove('w-fit');
    wrapperEl.classList.add('w-full');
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
    wrapperEl.classList.remove('w-full');
    wrapperEl.classList.add('w-fit');
  } else {
    wrapperEl.classList.remove('w-fit');
    wrapperEl.classList.add('w-full');
  }
}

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

const sameTableSummary = (
  left: EditorElementProps<typeof TablePlugin>['element'] | null | undefined,
  right: EditorElementProps<typeof TablePlugin>['element'] | null | undefined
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

type PassiveTableRemountListener = (force: boolean) => void;

const PASSIVE_TABLE_REMOUNT_LISTENERS = new WeakMap<
  Editor,
  Set<PassiveTableRemountListener>
>();
const PASSIVE_TABLE_DOM_LISTENERS = new WeakMap<
  Editor,
  Map<NodeKey, Set<() => void>>
>();
const PENDING_PASSIVE_TABLE_REMOUNT = new WeakSet<Editor>();

function subscribePassiveTableRemount(
  editor: Editor,
  listener: PassiveTableRemountListener
) {
  let listeners = PASSIVE_TABLE_REMOUNT_LISTENERS.get(editor);

  if (!listeners) {
    listeners = new Set();
    PASSIVE_TABLE_REMOUNT_LISTENERS.set(editor, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners?.delete(listener);
    if (listeners && listeners.size === 0) {
      PASSIVE_TABLE_REMOUNT_LISTENERS.delete(editor);
    }
  };
}

function subscribePassiveTableDomMount(
  editor: Editor,
  tableNodeKey: NodeKey,
  listener: () => void
) {
  let byKey = PASSIVE_TABLE_DOM_LISTENERS.get(editor);

  if (!byKey) {
    byKey = new Map();
    PASSIVE_TABLE_DOM_LISTENERS.set(editor, byKey);
  }
  let listeners = byKey.get(tableNodeKey);

  if (!listeners) {
    listeners = new Set();
    byKey.set(tableNodeKey, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners?.delete(listener);
    if (listeners && listeners.size === 0) {
      byKey?.delete(tableNodeKey);
      if (byKey && byKey.size === 0) {
        PASSIVE_TABLE_DOM_LISTENERS.delete(editor);
      }
    }
  };
}

function notifyPassiveTableDomMount(editor: Editor, tableNodeKey: NodeKey) {
  const listeners = PASSIVE_TABLE_DOM_LISTENERS.get(editor)?.get(tableNodeKey);

  if (!listeners || listeners.size === 0) return;
  for (const listener of listeners) {
    listener();
  }
}

function notifyAllPassiveTableDomMounts(editor: Editor) {
  const byKey = PASSIVE_TABLE_DOM_LISTENERS.get(editor);

  if (!byKey || byKey.size === 0) return;
  for (const listeners of byKey.values()) {
    for (const listener of listeners) {
      listener();
    }
  }
}

function notifyPassiveTableRemount(editor: Editor, force = true) {
  const listeners = PASSIVE_TABLE_REMOUNT_LISTENERS.get(editor);

  if (listeners && listeners.size > 0) {
    for (const listener of listeners) {
      listener(force);
    }
  }
  notifyAllPassiveTableDomMounts(editor);
}

function schedulePassiveTableRemount(editor: Editor) {
  if (
    PENDING_PASSIVE_TABLE_REMOUNT.has(editor) ||
    (!PASSIVE_TABLE_REMOUNT_LISTENERS.has(editor) &&
      !PASSIVE_TABLE_DOM_LISTENERS.has(editor))
  ) {
    return;
  }
  PENDING_PASSIVE_TABLE_REMOUNT.add(editor);
  queueMicrotask(() => {
    PENDING_PASSIVE_TABLE_REMOUNT.delete(editor);
    notifyPassiveTableRemount(editor, false);
  });
}

function ActivePassiveTableControls({
  authoredPreview,
  initialHoveredRowKey,
  initialPointer,
  isTableSelected,
  onBusyChange,
  selectedCellCount,
  tableEl,
  tableNodeKey,
  wrapperEl,
}: {
  authoredPreview: boolean;
  initialHoveredRowKey: NodeKey | null;
  initialPointer: InitialTablePointer | null;
  isTableSelected: boolean;
  onBusyChange?: (busy: boolean) => void;
  selectedCellCount: number;
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const defaultTableWidth = usePluginStore(
    TablePlugin,
    (state) => state.defaultTableWidth
  );
  const tableRef = React.useRef<HTMLTableElement | null>(tableEl);
  const wrapperRef = React.useRef<HTMLDivElement | null>(wrapperEl);
  const [hoveredRowKey, setHoveredRowKey] = React.useState<NodeKey | null>(
    initialHoveredRowKey
  );
  const [menuOpenRowKey, setMenuOpenRowKey] = React.useState<NodeKey | null>(
    null
  );
  const [columnMenuOpen, setColumnMenuOpen] = React.useState(false);
  const [isResizing, setIsResizing] = React.useState(false);
  const rowHandleSlotRef = React.useRef<HTMLDivElement | null>(null);
  const resizedRowsRef = React.useRef<Set<HTMLTableRowElement>>(new Set());

  React.useLayoutEffect(() => {
    tableRef.current = tableEl;
    wrapperRef.current = wrapperEl;
  }, [tableEl, wrapperEl]);

  const { element, selectedRowKey } = useEditorSelector(
    (innerEditor) => {
      const nextElement = innerEditor.read.nodes.get(tableNodeKey, {
        type: TablePlugin,
      })?.[0];
      let nextSelectedRowKey: NodeKey | null = null;

      if (nextElement && isTableSelected) {
        const tableApi = innerEditor.plugin(TablePlugin);
        const view = tableApi.read.selection();

        if (
          view?.rectangular &&
          view.tableKey === tableNodeKey &&
          view.cells.length > 0 &&
          view.bounds.minRow === view.bounds.maxRow &&
          view.bounds.minCol === 0 &&
          !(
            innerEditor.read.selection.nodeMode() !== null &&
            innerEditor.read.selection
              .nodes()
              .every(([, path]) => path.length === view.table[1].length)
          )
        ) {
          const tableNode = view.table[0];
          const colCount = tableApi.api.columnWidths(tableNode).length;

          if (colCount > 0 && view.bounds.maxCol === colCount - 1) {
            const rowNode = tableNode.children[view.bounds.minRow];

            nextSelectedRowKey = ElementApi.isElement(rowNode)
              ? innerEditor.key(rowNode)
              : null;
          }
        }
      }

      return {
        element: nextElement,
        selectedRowKey: nextSelectedRowKey,
      };
    },
    {
      dependsOn: ['selection', 'structure', 'properties', 'authored'],
      equalityFn: (left, right) =>
        left.selectedRowKey === right.selectedRowKey &&
        sameTableSummary(left.element, right.element),
    }
  );
  const resolvedWidths = usePluginStore(
    TablePlugin,
    () => (element ? editor.plugin(TablePlugin).api.columnWidths(element) : []),
    {
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every((width, index) => width === right[index]),
    }
  );

  React.useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const { target } = event;

      if (!(target instanceof Element)) return;
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key]'
      );

      if (rowEl && tableEl.contains(rowEl)) {
        const key = rowEl.getAttribute(
          'data-editor-node-key'
        ) as NodeKey | null;

        if (key) {
          setHoveredRowKey((prev) => (prev === key ? prev : key));
        }
        return;
      }
      if (target.closest('[data-table-row-handle-slot="true"]')) {
        return;
      }
      setHoveredRowKey((prev) => (prev === null ? prev : null));
    };

    const handlePointerLeave = () => {
      setHoveredRowKey(null);
    };

    wrapperEl.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    wrapperEl.addEventListener('pointerover', handlePointerMove, {
      passive: true,
    });
    wrapperEl.addEventListener('pointerleave', handlePointerLeave);

    return () => {
      wrapperEl.removeEventListener('pointermove', handlePointerMove);
      wrapperEl.removeEventListener('pointerover', handlePointerMove);
      wrapperEl.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, [tableEl, wrapperEl]);

  const activeRowKey = isResizing
    ? null
    : (menuOpenRowKey ?? hoveredRowKey ?? selectedRowKey);
  const activeRowElement = React.useMemo(() => {
    if (!element || !activeRowKey) return null;

    for (const child of element.children) {
      if (ElementApi.isElement(child) && editor.key(child) === activeRowKey) {
        return child as EditorElementProps<typeof TableRowPlugin>['element'];
      }
    }

    return null;
  }, [activeRowKey, editor, element]);

  React.useLayoutEffect(() => {
    const slotEl = rowHandleSlotRef.current;

    if (!slotEl || !activeRowKey || !activeRowElement) return undefined;

    const measure = () => {
      const rows = contentRows(tableEl);
      const rowEl = rows.find(
        (candidate) =>
          candidate.getAttribute('data-editor-node-key') === activeRowKey
      );

      if (!rowEl) {
        slotEl.style.visibility = 'hidden';
        return;
      }
      const wrapperRect = wrapperEl.getBoundingClientRect();
      const rowRect = rowEl.getBoundingClientRect();

      slotEl.style.top = `${rowRect.top - wrapperRect.top + rowRect.height / 2}px`;
      slotEl.style.visibility = '';
    };

    measure();
    const observer = new ResizeObserver(measure);

    observer.observe(tableEl);
    observer.observe(wrapperEl);

    return () => {
      observer.disconnect();
    };
  }, [activeRowElement, activeRowKey, element, tableEl, wrapperEl]);

  if (!element || readOnly || authoredPreview) return null;

  const hasStoredColumnWidths = Boolean(
    element.columnWidths?.some(
      (width) => typeof width === 'number' && width > 0
    )
  );
  const deferColumnResize =
    resolvedWidths.length * (element.children?.length ?? 0) >
    TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT;

  const applyRowResizeDom = (rowIndex: number, height: number) => {
    const row = contentRows(tableEl)[rowIndex];

    if (row) {
      resizedRowsRef.current.add(row);
      row.style.setProperty('--tableRowMinHeight', `${height}px`);
    }
  };

  const restoreCommittedResizeDom = () => {
    const liveElement = editor.read.nodes.get(tableNodeKey, {
      type: TablePlugin,
    })?.[0];

    if (liveElement) {
      syncPassiveTableColumnWidths(
        tableEl,
        wrapperEl,
        liveElement,
        editor.plugin(TablePlugin).api.columnWidths(liveElement),
        defaultTableWidth
      );
      const rows = contentRows(tableEl);

      for (const row of resizedRowsRef.current) {
        const index = rows.indexOf(row);
        const rowNode = index !== -1 ? liveElement.children[index] : null;
        const committedHeight =
          rowNode && ElementApi.isElement(rowNode)
            ? (rowNode as { height?: unknown }).height
            : undefined;

        if (typeof committedHeight === 'number' && committedHeight > 0) {
          row.style.setProperty('--tableRowMinHeight', `${committedHeight}px`);
        } else {
          row.style.removeProperty('--tableRowMinHeight');
        }
      }
    }
    resizedRowsRef.current.clear();
  };

  const handleMenuOpen = columnMenuOpen || menuOpenRowKey !== null;
  const updateBusy = (
    nextColumnMenuOpen: boolean,
    nextMenuOpenRowKey: NodeKey | null,
    nextIsResizing: boolean
  ) => {
    onBusyChange?.(
      nextColumnMenuOpen || nextMenuOpenRowKey !== null || nextIsResizing
    );
  };

  const overlayContent = (
    <div
      className="pointer-events-none absolute inset-0"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
    >
      <TableControls
        controlColumnWidth={0}
        deferColumnResize={deferColumnResize}
        element={element}
        hasStoredColumnWidths={hasStoredColumnWidths}
        initialPointer={initialPointer}
        tableNodeKey={tableNodeKey}
        tableRef={tableRef}
        wrapperEl={wrapperEl}
        wrapperRef={wrapperRef}
        onMenuOpenChange={(nextOpen) => {
          setColumnMenuOpen(nextOpen);
          updateBusy(nextOpen, menuOpenRowKey, isResizing);
        }}
        onResize={(resize) => {
          if (resize.rowIndex !== undefined) {
            applyRowResizeDom(resize.rowIndex, resize.height);
            return;
          }
          if (!deferColumnResize) {
            syncPassiveTableColumnWidths(
              tableEl,
              wrapperEl,
              element,
              resolvedWidths,
              defaultTableWidth,
              new Map(
                resize.columns.map(({ colIndex, width }) => [colIndex, width])
              )
            );
          }
        }}
        onResizeEnd={() => {
          setIsResizing(false);
          updateBusy(columnMenuOpen, menuOpenRowKey, false);
          restoreCommittedResizeDom();
        }}
        onResizeStart={() => {
          setIsResizing(true);
          updateBusy(columnMenuOpen, menuOpenRowKey, true);
        }}
      />
      {activeRowElement && activeRowKey && (
        <div
          ref={rowHandleSlotRef}
          className="pointer-events-auto absolute start-0 z-51 h-6 w-4 -translate-y-1/2"
          data-table-row-handle-slot="true"
          style={{ visibility: 'hidden' }}
        >
          <RowDragHandle
            key={activeRowKey}
            element={activeRowElement}
            forceVisible={hoveredRowKey === activeRowKey}
            rowSelected={selectedRowKey === activeRowKey}
            onMenuOpenChange={(nextOpen) => {
              const nextKey = nextOpen ? activeRowKey : null;

              setMenuOpenRowKey(nextKey);
              updateBusy(columnMenuOpen, nextKey, isResizing);
            }}
          />
        </div>
      )}
    </div>
  );

  return createPortal(
    <TableFloatingToolbarBase
      authoredPreview={authoredPreview}
      handleMenuOpen={handleMenuOpen}
      selected={isTableSelected}
      selectedCellCount={selectedCellCount}
      tableNodeKey={tableNodeKey}
    >
      {overlayContent}
    </TableFloatingToolbarBase>,
    wrapperEl
  );
}

function resolvePassiveTableDom(
  editor: ReturnType<typeof useEditor>,
  tableNodeKey: NodeKey
): {
  tableEl: HTMLTableElement;
  wrapperEl: HTMLDivElement;
} | null {
  const tableNode = editor.read.nodes.get(tableNodeKey, {
    type: TablePlugin,
  })?.[0];

  if (!tableNode) return null;
  const hostEl = editor.api.dom.resolveDOMNode(tableNode);

  if (!(hostEl instanceof HTMLElement) || !hostEl.isConnected) return null;
  const wrapperEl = hostEl.querySelector<HTMLDivElement>(
    '[data-table-wrapper="true"]'
  );
  const tableEl = wrapperEl?.querySelector<HTMLTableElement>(
    ':scope > table[data-table-passive="true"]'
  );

  if (!wrapperEl || !tableEl) return null;

  return { tableEl, wrapperEl };
}

function PassiveSelectedTableToolbar({
  authoredPreview,
  selectedCellCount,
  tableNodeKey,
  wrapperEl,
}: {
  authoredPreview: boolean;
  selectedCellCount: number;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}) {
  const readOnly = useEditorReadOnly();

  if (readOnly || authoredPreview) return null;

  return createPortal(
    <TableFloatingToolbarBase
      authoredPreview={authoredPreview}
      selected
      selectedCellCount={selectedCellCount}
      tableNodeKey={tableNodeKey}
    >
      <div
        className="pointer-events-none absolute inset-0"
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
      />
    </TableFloatingToolbarBase>,
    wrapperEl
  );
}

function usePassiveTableDom(
  editor: ReturnType<typeof useEditor>,
  tableNodeKey: NodeKey | null
): {
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
} | null {
  const snapshotRef = React.useRef<{
    tableEl: HTMLTableElement;
    tableNodeKey: NodeKey;
    wrapperEl: HTMLDivElement;
  } | null>(null);

  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      if (!tableNodeKey) return () => {};
      const syncAndCheck = () => {
        onStoreChange();
      };
      const stopCommit = editor.subscribeCommit(({ changed }) => {
        if (!changed.has('structure')) return;
        syncAndCheck();
      });
      const stopRemount = subscribePassiveTableDomMount(
        editor,
        tableNodeKey,
        syncAndCheck
      );

      return () => {
        stopCommit();
        stopRemount();
      };
    },
    [editor, tableNodeKey]
  );

  const getSnapshot = () => {
    if (!tableNodeKey) {
      snapshotRef.current = null;
      return null;
    }
    const resolved = resolvePassiveTableDom(editor, tableNodeKey);

    if (!resolved) {
      snapshotRef.current = null;
      return null;
    }
    const prev = snapshotRef.current;

    if (
      prev &&
      prev.tableNodeKey === tableNodeKey &&
      prev.tableEl === resolved.tableEl &&
      prev.wrapperEl === resolved.wrapperEl
    ) {
      return prev;
    }
    const next = {
      tableEl: resolved.tableEl,
      tableNodeKey,
      wrapperEl: resolved.wrapperEl,
    };

    snapshotRef.current = next;
    return next;
  };

  return React.useSyncExternalStore(subscribe, getSnapshot, () => null);
}

const hasTableByTypeIndex = defineIndex<boolean>('table:has-tables', {
  compute: (ctx, tableType) =>
    tableType.length > 0 && ctx.nodes.byType(tableType).length > 0,
  keyed: true,
});

export function TableActiveOverlay() {
  const editor = useEditor();
  const tableType = editor.plugin(TablePlugin).schema?.type ?? '';
  const hasTables = useEditorIndex(hasTableByTypeIndex, tableType);

  if (!hasTables) return null;

  return <ActiveTableOverlay />;
}

function ActiveTableOverlay() {
  const editor = useEditor();
  const defaultTableWidth = usePluginStore(
    TablePlugin,
    (state) => state.defaultTableWidth
  );
  const { authoredPreview, selectedCellCount, selectedTableKey } =
    useEditorSelector(
      (innerEditor) => {
        const authored = innerEditor.plugin(AuthoredPlugin);
        const authoredView = authored.installed ? authored.read.view() : null;
        const nextAuthoredPreview =
          authoredView !== null && 'preview' in authoredView;
        const sel = innerEditor.read.selection.value();

        if (sel === null) {
          return {
            authoredPreview: nextAuthoredPreview,
            selectedCellCount: 0,
            selectedTableKey: null,
          };
        }

        if (SelectionApi.isText(sel) && RangeApi.isCollapsed(sel)) {
          const selRoot = SelectionApi.root(sel);

          if (selRoot === innerEditor.read.view.root()) {
            const cellEntry = innerEditor.read.nodes.above({
              at: sel.anchor,
              type: TableCellPlugin,
            });

            if (!cellEntry) {
              return {
                authoredPreview: nextAuthoredPreview,
                selectedCellCount: 0,
                selectedTableKey: null,
              };
            }

            const tableEntry = innerEditor.read.nodes.above({
              at:
                selRoot === undefined
                  ? cellEntry[1]
                  : { offset: 0, path: cellEntry[1], root: selRoot },
              type: TablePlugin,
            });

            if (tableEntry) {
              return {
                authoredPreview: nextAuthoredPreview,
                selectedCellCount: 1,
                selectedTableKey: innerEditor.key(tableEntry[0]) ?? null,
              };
            }
          }
        }

        const view = innerEditor.plugin(TablePlugin).read.selection();

        return {
          authoredPreview: nextAuthoredPreview,
          selectedCellCount: view ? view.cells.length : 0,
          selectedTableKey: view?.tableKey ?? null,
        };
      },
      {
        dependsOn: ['selection', 'structure', 'authored'],
        equalityFn: (left, right) =>
          left.authoredPreview === right.authoredPreview &&
          left.selectedCellCount === right.selectedCellCount &&
          left.selectedTableKey === right.selectedTableKey,
      }
    );
  const [hovered, setHovered] = React.useState<{
    initialHoveredRowKey: NodeKey | null;
    initialPointer: InitialTablePointer | null;
    tableNodeKey: NodeKey;
  } | null>(null);
  const hoverClearTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const busyRef = React.useRef(false);
  const clearWhenIdleRef = React.useRef(false);
  const selectedLive = usePassiveTableDom(editor, selectedTableKey);
  const hoveredDom = usePassiveTableDom(editor, hovered?.tableNodeKey ?? null);

  const cancelHoverClear = React.useCallback(() => {
    clearWhenIdleRef.current = false;
    if (hoverClearTimerRef.current !== null) {
      clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
  }, []);

  const scheduleHoverClear = React.useCallback(() => {
    if (busyRef.current) {
      clearWhenIdleRef.current = true;
      return;
    }
    if (hoverClearTimerRef.current !== null) return;
    hoverClearTimerRef.current = setTimeout(() => {
      hoverClearTimerRef.current = null;
      if (busyRef.current) {
        clearWhenIdleRef.current = true;
        return;
      }
      setHovered((prev) => (prev === null ? prev : null));
    }, 200);
  }, []);

  const handleBusyChange = React.useCallback(
    (busy: boolean) => {
      busyRef.current = busy;
      if (!busy && clearWhenIdleRef.current) {
        clearWhenIdleRef.current = false;
        scheduleHoverClear();
      }
    },
    [scheduleHoverClear]
  );

  React.useLayoutEffect(() => {
    const root = editor.api.dom.root();

    if (!root) return undefined;
    const tableApi = editor.plugin(TablePlugin).api;
    const syncedTableState = new WeakMap<
      HTMLTableElement,
      Readonly<{
        colCount: number;
        columnWidths: TableElementNode['columnWidths'];
        defaultTableWidth: number | null;
        element: TableElementNode;
        layout: TableElementNode['layout'];
        wrapperEl: HTMLDivElement;
      }>
    >();

    const getLogicalFirstRowColumnCount = (
      element: TableElementNode
    ): number => {
      const firstRow = element.children[0];

      if (!firstRow || !ElementApi.isElement(firstRow)) return 0;

      let count = 0;

      for (const cell of firstRow.children) {
        if (!ElementApi.isElement(cell)) continue;
        const raw = (cell as { colSpan?: unknown }).colSpan;

        count +=
          typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 1;
      }

      return count;
    };

    const syncTables = (force = false) => {
      const liveTables = root.getElementsByTagName('table');

      if (liveTables.length === 0) return;

      for (const tableEl of liveTables) {
        if (tableEl.getAttribute('data-table-passive') !== 'true') continue;
        const wrapperEl = tableEl.closest<HTMLDivElement>(
          '[data-table-wrapper="true"]'
        );
        const hostEl = wrapperEl?.closest<HTMLElement>(
          '[data-editor-node-key]'
        );
        const tableNodeKey = hostEl?.getAttribute(
          'data-editor-node-key'
        ) as NodeKey | null;

        if (!wrapperEl || !tableNodeKey) continue;
        const element = editor.read.nodes.get(tableNodeKey, {
          type: TablePlugin,
        })?.[0];

        if (!element) continue;
        const prevSynced = syncedTableState.get(tableEl);

        if (
          !force &&
          prevSynced &&
          prevSynced.element === element &&
          prevSynced.defaultTableWidth === defaultTableWidth &&
          prevSynced.wrapperEl === wrapperEl
        ) {
          continue;
        }

        const colCount = getLogicalFirstRowColumnCount(element);

        if (
          !force &&
          prevSynced &&
          prevSynced.columnWidths === element.columnWidths &&
          prevSynced.colCount === colCount &&
          prevSynced.layout === element.layout &&
          prevSynced.defaultTableWidth === defaultTableWidth &&
          prevSynced.wrapperEl === wrapperEl
        ) {
          syncedTableState.set(tableEl, {
            ...prevSynced,
            element,
          });
          continue;
        }
        const hasStoredWidths = Boolean(
          element.columnWidths?.some(
            (width) => typeof width === 'number' && width > 0
          )
        );
        const hasExistingColgroup = Boolean(
          tableEl.querySelector(
            ':scope > colgroup[data-table-passive-colgroup="true"]'
          )
        );

        if (
          !hasStoredWidths &&
          defaultTableWidth === null &&
          !hasExistingColgroup &&
          !element.layout
        ) {
          syncedTableState.set(tableEl, {
            colCount,
            columnWidths: element.columnWidths,
            defaultTableWidth,
            element,
            layout: element.layout,
            wrapperEl,
          });
          continue;
        }
        syncPassiveTableColumnWidths(
          tableEl,
          wrapperEl,
          element,
          tableApi.columnWidths(element),
          defaultTableWidth
        );
        syncedTableState.set(tableEl, {
          colCount,
          columnWidths: element.columnWidths,
          defaultTableWidth,
          element,
          layout: element.layout,
          wrapperEl,
        });
      }
    };

    syncTables();

    const stopCommit = editor.subscribeCommit(({ changed }) => {
      if (
        !changed.has('document') ||
        (!changed.has('structure') && !changed.has('properties'))
      ) {
        return;
      }
      syncTables();
    });
    const stopRemount = subscribePassiveTableRemount(editor, (force) => {
      syncTables(force);
    });
    const onPagedRemount = () => {
      syncTables(true);
      notifyAllPassiveTableDomMounts(editor);
    };

    root.addEventListener('editor-dom-freeze-change', onPagedRemount);

    return () => {
      stopCommit();
      stopRemount();
      root.removeEventListener('editor-dom-freeze-change', onPagedRemount);
    };
  }, [defaultTableWidth, editor]);

  React.useEffect(() => {
    const root = editor.api.dom.root();

    if (!root) return undefined;

    const handlePointerOver = (event: PointerEvent) => {
      const { target } = event;

      if (!(target instanceof Element)) return;
      const tableEl =
        target.closest<HTMLTableElement>('table[data-table-passive="true"]') ??
        target
          .closest<HTMLDivElement>('[data-table-wrapper="true"]')
          ?.querySelector<HTMLTableElement>(
            ':scope > table[data-table-passive="true"]'
          ) ??
        null;

      if (!tableEl || !root.contains(tableEl)) {
        if (event.buttons === 0) scheduleHoverClear();
        return;
      }
      const wrapperEl = tableEl.closest<HTMLDivElement>(
        '[data-table-wrapper="true"]'
      );
      const hostEl = wrapperEl?.closest<HTMLElement>('[data-editor-node-key]');
      const tableNodeKey = hostEl?.getAttribute(
        'data-editor-node-key'
      ) as NodeKey | null;

      if (!wrapperEl || !tableNodeKey) return;
      cancelHoverClear();
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key]'
      );
      const initialHoveredRowKey =
        rowEl && tableEl.contains(rowEl)
          ? (rowEl.getAttribute('data-editor-node-key') as NodeKey | null)
          : null;

      const initialPointer: InitialTablePointer = {
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: event.pointerType,
        target,
      };

      setHovered((prev) =>
        prev?.tableNodeKey === tableNodeKey
          ? prev
          : { initialHoveredRowKey, initialPointer, tableNodeKey }
      );
    };

    const handlePointerLeave = (event: PointerEvent) => {
      if (event.buttons === 0) scheduleHoverClear();
    };

    const handleMouseDown = (event: MouseEvent) => {
      const { target } = event;

      if (!(target instanceof Element)) return;
      if (!target.closest('[data-table-wrapper="true"]')) {
        if (!busyRef.current) {
          cancelHoverClear();
          setHovered((prev) => (prev === null ? prev : null));
        }
        return;
      }
      if (event.button !== 0 || event.ctrlKey) return;
      if (!target.closest('table[data-table-passive="true"]')) return;
      const selection = editor.plugin(TablePlugin).read.selection();

      if ((selection?.cells.length ?? 0) > 1) {
        const current = editor.read.selection.value();

        if (SelectionApi.isGrid(current) || SelectionApi.isNode(current)) {
          const cellEl = target.closest<HTMLTableCellElement>(
            'td[data-editor-node-key], th[data-editor-node-key]'
          );
          const cellKey = cellEl?.getAttribute(
            'data-editor-node-key'
          ) as NodeKey | null;
          const cellPath =
            (cellKey ? editor.read.nodes.get(cellKey)?.[1] : undefined) ??
            selection?.cells[0]?.[1];
          const point = cellPath ? editor.read.points.start(cellPath) : null;

          if (point) editor.update.selection.set(point);
        } else {
          editor.update.selection.collapse();
        }
      }
    };

    root.addEventListener('pointerover', handlePointerOver, { passive: true });
    root.addEventListener('pointerleave', handlePointerLeave);
    root.addEventListener('mousedown', handleMouseDown);

    return () => {
      cancelHoverClear();
      root.removeEventListener('pointerover', handlePointerOver);
      root.removeEventListener('pointerleave', handlePointerLeave);
      root.removeEventListener('mousedown', handleMouseDown);
    };
  }, [cancelHoverClear, editor, scheduleHoverClear]);

  const active =
    hovered && hoveredDom
      ? {
          initialHoveredRowKey: hovered.initialHoveredRowKey,
          initialPointer: hovered.initialPointer,
          tableEl: hoveredDom.tableEl,
          tableNodeKey: hoveredDom.tableNodeKey,
          wrapperEl: hoveredDom.wrapperEl,
        }
      : selectedLive
        ? {
            initialHoveredRowKey: null,
            initialPointer: null,
            tableEl: selectedLive.tableEl,
            tableNodeKey: selectedLive.tableNodeKey,
            wrapperEl: selectedLive.wrapperEl,
          }
        : null;
  const activeTableKey = active?.tableNodeKey ?? null;

  React.useEffect(() => {
    busyRef.current = false;
  }, [activeTableKey]);

  const separateSelectedToolbar =
    selectedLive && active?.tableNodeKey !== selectedLive.tableNodeKey;

  return (
    <>
      {active && (
        <ActivePassiveTableControls
          key={active.tableNodeKey}
          authoredPreview={authoredPreview}
          initialHoveredRowKey={active.initialHoveredRowKey}
          initialPointer={active.initialPointer}
          isTableSelected={selectedTableKey === active.tableNodeKey}
          onBusyChange={handleBusyChange}
          selectedCellCount={
            selectedTableKey === active.tableNodeKey ? selectedCellCount : 0
          }
          tableEl={active.tableEl}
          tableNodeKey={active.tableNodeKey}
          wrapperEl={active.wrapperEl}
        />
      )}
      {separateSelectedToolbar && (
        <PassiveSelectedTableToolbar
          key={`toolbar:${selectedLive.tableNodeKey}`}
          authoredPreview={authoredPreview}
          selectedCellCount={selectedCellCount}
          tableNodeKey={selectedLive.tableNodeKey}
          wrapperEl={selectedLive.wrapperEl}
        />
      )}
    </>
  );
}

export const TableKit = [
  TablePlugin.configure({
    component: TableElement,
    initialState: { defaultTableWidth: null },
    slots: { afterEditable: TableActiveOverlay },
  }),
  TableRowPlugin.configure({ component: TableRowElement }),
  TableCellPlugin.configure({ component: TableCellElement }),
];

function BorderIcon({
  side,
}: {
  side: 'top' | 'right' | 'bottom' | 'left' | 'none' | 'outer';
}) {
  const border = {
    top: 'M1 1h12',
    right: 'M13 1v12',
    bottom: 'M1 13h12',
    left: 'M1 1v12',
    none: '',
    outer: 'M1 1h12v12H1z',
  }[side];

  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="15"
      viewBox="0 0 15 15"
      width="15"
    >
      <path
        d="M1 1h12v12H1z M7 1v12 M1 7h12"
        stroke="currentColor"
        strokeDasharray="0 2"
        strokeLinecap="round"
      />
      <path d={border} stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
