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
import { ElementApi, type NodeKey, RangeApi, SelectionApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import { useTableRowPageBreak } from 'platejs/pagination/react';
import {
  BoldPlugin,
  type Editor,
  type EditorElementProps,
  EditorElement,
  ItalicPlugin,
  TextAlignPlugin,
  UnderlinePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelected,
  useElementSelector,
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

type TableResizeContextValue = {
  rowSizeOverrides: Map<string, number>;
};

const TABLE_CONTROL_COLUMN_WIDTH = 16;

const TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT = 1200;

const TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS = 150;

const TableResizeContext = React.createContext<TableResizeContextValue | null>(
  null
);

const noopHandleMenuOpenChange = (_open: boolean) => {};

const TablePresentationContext = React.createContext({
  borderless: false,
  compact: false,
  hasControls: false,
  leadingHeaderRows: 0,
  needsCellSelector: true,
  onHandleMenuOpenChange: noopHandleMenuOpenChange,
  stickyColumn: false,
  stickyHeader: false,
  striped: false,
});

const ROW_HAS_CUSTOM_CELL_CACHE = new WeakMap<object, boolean>();

const rowHasCustomCell = (row: unknown): boolean => {
  if (!ElementApi.isElement(row)) return true;

  const cached = ROW_HAS_CUSTOM_CELL_CACHE.get(row);

  if (cached !== undefined) return cached;

  let hasCustom = false;

  for (const child of row.children) {
    if (!ElementApi.isElement(child)) {
      hasCustom = true;
      break;
    }

    const cell = child as {
      borders?: unknown;
      colSpan?: number;
      rowSpan?: number;
    };

    if (
      (cell.colSpan !== undefined && cell.colSpan !== 1) ||
      (cell.rowSpan !== undefined && cell.rowSpan !== 1) ||
      cell.borders !== undefined
    ) {
      hasCustom = true;
      break;
    }
  }

  ROW_HAS_CUSTOM_CELL_CACHE.set(row, hasCustom);

  return hasCustom;
};

const tableHasCustomCells = (
  table: EditorElementProps<typeof TablePlugin>['element']
): boolean => {
  for (const row of table.children) {
    if (rowHasCustomCell(row)) return true;
  }

  return false;
};

/**
 * Turns off the generic column sort and CSV copy for tables whose host owns
 * row order and export, such as formula ledgers where sorting would rewrite
 * cell references.
 */
export const TableDataToolsContext = React.createContext({
  csv: true,
  sort: true,
});

function useTableResizeContext() {
  const context = React.useContext(TableResizeContext);

  if (!context) {
    throw new Error('TableResizeContext is missing');
  }

  return context;
}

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

const sumWidths = (widths: readonly number[], end: number) =>
  widths.slice(0, end).reduce((total, width) => total + width, 0);

export function TableElement({
  afterTable,
  ...props
}: EditorElementProps<typeof TablePlugin> & {
  afterTable?: React.ReactNode;
}) {
  const { children } = props;
  const editor = useEditor();
  const { api } = editor.plugin(TablePlugin);
  const readOnly = useEditorReadOnly();
  const authoredPreview = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );
  const blockSelected = useElementSelected({ mode: 'node' });
  const hasControls = !readOnly && !authoredPreview;
  const controlColumnWidth = hasControls ? TABLE_CONTROL_COLUMN_WIDTH : 0;
  const tableRef = React.useRef<HTMLTableElement>(null);
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const activeRowElementRef = React.useRef<HTMLTableRowElement | null>(null);
  const [colSizeOverrides, setColSizeOverrides] = React.useState(
    new Map<number, number>()
  );
  const [rowSizeOverrides, setRowSizeOverrides] = React.useState(
    new Map<string, number>()
  );
  const [handleMenuOpen, setHandleMenuOpen] = React.useState(false);
  const marginLeft = props.element.marginLeft ?? 0;
  const baseColSizes = usePluginStore(
    TablePlugin,
    () => api.columnWidths(props.element),
    {
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every((width, index) => width === right[index]),
    }
  );
  const defaultTableWidth = usePluginStore(
    TablePlugin,
    (state) => state.defaultTableWidth
  );
  const hasPendingColumnWidthsWrite = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);

      return Boolean(
        authored.installed &&
        authored.read
          .reviewOf(props.element)
          .marks.some(
            (mark) => mark.kind === 'format' && mark.key === 'columnWidths'
          )
      );
    },
    { dependsOn: 'authored' }
  );
  const rawColumnWidths = props.element.columnWidths;
  const columnWidths = React.useMemo(
    () =>
      baseColSizes.map((width, index) => colSizeOverrides.get(index) ?? width),
    [baseColSizes, colSizeOverrides]
  );
  const useResolvedWidths =
    defaultTableWidth !== null || hasPendingColumnWidthsWrite;
  const explicitColumnWidths = React.useMemo(
    () =>
      columnWidths.map((colSize, index) => {
        const override = colSizeOverrides.get(index);

        if (override !== undefined) return override;
        if (useResolvedWidths) return colSize;

        return typeof rawColumnWidths?.[index] === 'number' &&
          rawColumnWidths[index] > 0
          ? rawColumnWidths[index]
          : null;
      }),
    [colSizeOverrides, columnWidths, rawColumnWidths, useResolvedWidths]
  );
  const hasStoredColumnWidths = Boolean(
    rawColumnWidths?.some((width) => typeof width === 'number' && width > 0)
  );
  const hasAllExplicitWidths =
    explicitColumnWidths.length > 0 &&
    explicitColumnWidths.every((width) => width !== null);
  const deferColumnResize =
    columnWidths.length * (props.element.children?.length ?? 0) >
    TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT;
  const tableNodeKey = props.editor.key(props.element);
  const hasExpandedCellSelection = useEditorSelector((innerEditor) => {
    const sel = innerEditor.read.selection();

    if (!sel || (RangeApi.isRange(sel) && RangeApi.isCollapsed(sel))) {
      return false;
    }

    const view = innerEditor.plugin(TablePlugin).read.selection();

    return Boolean(view?.tableKey === tableNodeKey && view.cells.length > 1);
  });
  const hasMultiRowSelection = useEditorSelector((innerEditor) => {
    const sel = innerEditor.read.selection();

    if (!sel || (RangeApi.isRange(sel) && RangeApi.isCollapsed(sel))) {
      return false;
    }

    const view = innerEditor.plugin(TablePlugin).read.selection();

    return Boolean(
      view?.rectangular &&
      view.tableKey === tableNodeKey &&
      view.cells.length > 1 &&
      view.bounds.maxRow > view.bounds.minRow
    );
  });

  const clearResize = () => {
    if (activeRowElementRef.current) {
      delete activeRowElementRef.current.dataset.tableResizing;
      activeRowElementRef.current = null;
    }
    setColSizeOverrides(new Map());
    setRowSizeOverrides(new Map());
  };
  const previewResize = (resize: TableResize) => {
    if (resize.rowIndex !== undefined) {
      const { height, rowIndex } = resize;
      const table = tableRef.current;
      const rowKey = table
        ? contentRows(table)[rowIndex]?.getAttribute('data-editor-node-key')
        : null;

      if (!rowKey) return;
      setRowSizeOverrides((overrides) =>
        new Map(overrides).set(rowKey, height)
      );
      return;
    }

    if (deferColumnResize) return;
    setColSizeOverrides(
      new Map(resize.columns.map(({ colIndex, width }) => [colIndex, width]))
    );
  };
  const startResizePreview = (handle: TableResizeHandle) => {
    const table = tableRef.current;

    if (!table) return;
    const rows = contentRows(table);

    if (handle.rowIndex !== undefined) {
      const row = rows[handle.rowIndex];

      activeRowElementRef.current = row ?? null;
      if (row) row.dataset.tableResizing = 'true';
      return;
    }
    if (!deferColumnResize) {
      const nextOverrides = new Map<string, number>();

      for (const row of rows) {
        const rowKey = row.getAttribute('data-editor-node-key');

        if (rowKey) {
          nextOverrides.set(rowKey, row.getBoundingClientRect().height);
        }
      }
      setRowSizeOverrides(nextOverrides);
    }
  };
  const tableResizeContext = React.useMemo(
    () => ({ rowSizeOverrides }),
    [rowSizeOverrides]
  );
  const { borderStyle, density, layout, stickyColumn, stickyHeader, striped } =
    props.element;
  const expanded = layout === 'wide' || layout === 'full';
  const leadingHeaderRows = useElementSelector(TablePlugin, (node) => {
    const index = node.children.findIndex(
      (row) =>
        !ElementApi.isElement(row) ||
        !row.children.some((cell) => ElementApi.isElement(cell)) ||
        row.children.some(
          (cell) => ElementApi.isElement(cell) && cell.header !== true
        )
    );

    return index === -1 ? node.children.length : index;
  });
  const repeatHeaderRows = useElementSelector(TablePlugin, (node) => {
    if (node.stickyHeader !== true) return 0;
    const count = countSafeLeadingHeaderRows(node.children);

    return count > 0 && count < node.children.length ? count : 0;
  });
  const splitChildren = splitTableChildren(children, repeatHeaderRows);
  const pinnedHeaderChildren = splitChildren?.header ?? null;
  const bodyChildren = splitChildren?.body ?? null;
  const needsCellSelector =
    (borderStyle !== undefined && borderStyle !== 'grid') ||
    stickyColumn === true ||
    stickyHeader === true ||
    striped === true ||
    tableHasCustomCells(props.element);
  const tablePresentation = React.useMemo(
    () => ({
      borderless: borderStyle === 'none',
      compact: density === 'compact',
      hasControls,
      leadingHeaderRows,
      needsCellSelector,
      onHandleMenuOpenChange: setHandleMenuOpen,
      stickyColumn: stickyColumn === true,
      stickyHeader: stickyHeader === true,
      striped: striped === true,
    }),
    [
      borderStyle,
      density,
      hasControls,
      leadingHeaderRows,
      needsCellSelector,
      setHandleMenuOpen,
      stickyColumn,
      stickyHeader,
      striped,
    ]
  );
  const tableStyle = React.useMemo(
    () => ({
      minWidth: expanded ? '100%' : undefined,
      width: hasAllExplicitWidths
        ? `${sumWidths(columnWidths, columnWidths.length) + controlColumnWidth}px`
        : '100%',
    }),
    [controlColumnWidth, columnWidths, expanded, hasAllExplicitWidths]
  );

  const tableEl = (
    /* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- [P0 behavior-boundary] A new table interaction collapses the prior expanded cell selection. */
    <table
      ref={tableRef}
      data-editor-repeat-header-rows={
        repeatHeaderRows > 0 ? String(repeatHeaderRows) : undefined
      }
      data-multi-row-selection={hasMultiRowSelection ? 'true' : undefined}
      data-table-sticky-header={stickyHeader === true ? 'true' : undefined}
      className={cn(
        'me-0 table h-px table-fixed border-collapse',
        hasControls && 'ms-px',
        hasMultiRowSelection &&
          '[&_.editor-row-drag-handle:not([aria-expanded=true])]:hidden',
        blockSelected &&
          '[&_:is(td,th)[data-editor-node-key]]:before:z-10 [&_:is(td,th)[data-editor-node-key]]:before:bg-(--node-selection-tint)',
        hasExpandedCellSelection && '[&_*::selection]:bg-transparent'
      )}
      style={tableStyle}
      onMouseDown={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-table-control-col]')
        ) {
          return;
        }
        if (
          (editor.plugin(TablePlugin).read.selection()?.cells.length ?? 0) > 1
        ) {
          editor.update.selection.collapse();
        }
      }}
    >
      {columnWidths.length > 0 && (
        <colgroup>
          {hasControls && (
            <col
              data-table-control-col=""
              style={{
                maxWidth: TABLE_CONTROL_COLUMN_WIDTH,
                minWidth: TABLE_CONTROL_COLUMN_WIDTH,
                width: TABLE_CONTROL_COLUMN_WIDTH,
              }}
            />
          )}
          {explicitColumnWidths.map((explicitWidth, index) => (
            <col
              key={index}
              style={
                explicitWidth !== null
                  ? {
                      maxWidth: explicitWidth,
                      minWidth: explicitWidth,
                      width: explicitWidth,
                    }
                  : undefined
              }
            />
          ))}
        </colgroup>
      )}
      <TablePresentationContext value={tablePresentation}>
        {pinnedHeaderChildren && (
          <thead className="min-w-full print:table-header-group">
            {pinnedHeaderChildren}
          </thead>
        )}
        <tbody className="min-w-full">{bodyChildren ?? children}</tbody>
      </TablePresentationContext>
    </table>
  );

  const content = (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-node-selection-highlight': 'self',
        'data-table-layout': layout,
      }}
      className={cn(
        'overflow-x-auto pt-5 pb-7',
        hasControls && '-ms-4 pe-7',
        // The scroll box must wrap the controls wrapper so sticky header cells
        // and the hover controls share one scroll origin. In Paged mode and
        // print, tables flow across pages and repeat pinned headers instead of
        // clipping inside an inner scroll box.
        stickyHeader &&
          'max-h-[480px] overflow-y-auto [[data-editor-paged=true]_&]:max-h-none [[data-editor-paged=true]_&]:overflow-y-visible print:max-h-none print:overflow-y-visible',
        layout === 'wide' &&
          (hasControls
            ? 'md:-ms-14 md:-me-10 lg:-ms-20 lg:-me-16'
            : 'md:-mx-10 lg:-mx-16'),
        layout === 'full' &&
          (hasControls
            ? 'md:-ms-20 md:-me-16 lg:-ms-32 lg:-me-28'
            : 'md:-mx-16 lg:-mx-28')
      )}
      style={{ paddingInlineStart: marginLeft }}
    >
      <TableResizeContext value={tableResizeContext}>
        {hasControls ? (
          <TableControls
            controlColumnWidth={controlColumnWidth}
            deferColumnResize={deferColumnResize}
            element={props.element}
            fitContent={hasAllExplicitWidths && !expanded}
            hasStoredColumnWidths={hasStoredColumnWidths}
            tableNodeKey={tableNodeKey}
            tableRef={tableRef}
            wrapperRef={wrapperRef}
            onMenuOpenChange={setHandleMenuOpen}
            onResize={previewResize}
            onResizeEnd={clearResize}
            onResizeStart={startResizePreview}
          >
            {tableEl}
          </TableControls>
        ) : (
          <div
            ref={wrapperRef}
            className={cn(
              'relative',
              hasAllExplicitWidths && !expanded ? 'w-fit' : 'w-full'
            )}
          >
            {tableEl}
          </div>
        )}
      </TableResizeContext>
      {afterTable && (
        <div contentEditable={false} data-editor-root-chrome-ignore="true">
          {afterTable}
        </div>
      )}
    </EditorElement>
  );

  if (readOnly || authoredPreview) {
    return content;
  }

  return (
    <TableFloatingToolbar
      handleMenuOpen={handleMenuOpen}
      tableNodeKey={tableNodeKey}
    >
      {content}
    </TableFloatingToolbar>
  );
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

  const syncResizeTargets = () => {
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
      return;
    }

    if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(table);
      resizeObserver.observe(wrapper);
    }

    if (!resizeObserver) return;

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
  };

  const measure = () => {
    syncResizeTargets();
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

function TableControls({
  children,
  controlColumnWidth,
  deferColumnResize,
  element,
  fitContent,
  hasStoredColumnWidths,
  tableNodeKey,
  tableRef,
  wrapperRef,
  onMenuOpenChange,
  onResize,
  onResizeEnd,
  onResizeStart,
}: {
  children: React.ReactNode;
  controlColumnWidth: number;
  deferColumnResize: boolean;
  element: EditorElementProps<typeof TablePlugin>['element'];
  fitContent: boolean;
  hasStoredColumnWidths: boolean;
  tableNodeKey: NodeKey;
  tableRef: React.RefObject<HTMLTableElement | null>;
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
      dependsOn: ['document', 'selection'],
      equalityFn: tableLockStateEqual,
    }
  );
  const menuLeft = columnMenu?.rtl ? 'next' : 'previous';
  const menuRight = columnMenu?.rtl ? 'previous' : 'next';
  const extendRowProps = controls.getExtendBarProps('row');
  const extendColProps = controls.getExtendBarProps('column');
  const pageSlices = useTablePageSlices(tableRef, wrapperRef);

  return (
    <div
      ref={wrapperRef}
      {...controls.wrapperProps}
      className={cn(
        'group/table relative [&:active:not(:has([data-table-resize-handle]:active))_[data-table-resize-handle]]:cursor-text [&:is(:hover,[data-table-hovered])>[data-table-extend-bar]]:opacity-100 [&:is(:hover,[data-table-hovered])>[data-table-overlay]_:is([data-table-column-handle],[data-table-insert-line])]:opacity-100',
        children === null ? 'h-full w-full' : fitContent ? 'w-fit' : 'w-full'
      )}
    >
      <div
        {...controls.dragIndicatorProps}
        className={cn(
          'pointer-events-none absolute z-36 hidden w-[3px] [translate:-1.5px_0]',
          pageSlices.length > 1 ? 'top-0 h-0' : 'inset-y-0 bg-ring/70'
        )}
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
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
      {children}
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
                  const at = controls.getColumnInsertTarget(colIndex, false);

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
                    editor.plugin(TablePlugin).update.duplicateColumn({ at });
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
                checked={columnMenu?.isHeader === true}
                disabled={!columnMenu?.canHeader}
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
                        colIndex === null ? null : columnSelectionFor(colIndex);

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

type DismissedTableToolbarRecord = {
  listeners: Set<() => void>;
  outsidePress: boolean;
  releaseTimer: ReturnType<typeof globalThis.setTimeout> | null;
  stopCommit: (() => void) | null;
  stopListeners: (() => void) | null;
  tableNodeKey: NodeKey | null;
};

const dismissedTableToolbars = new WeakMap<
  Editor,
  DismissedTableToolbarRecord
>();

function getDismissedTableToolbarRecord(
  editor: Editor
): DismissedTableToolbarRecord {
  let record = dismissedTableToolbars.get(editor);

  if (!record) {
    record = {
      listeners: new Set(),
      outsidePress: false,
      releaseTimer: null,
      stopCommit: null,
      stopListeners: null,
      tableNodeKey: null,
    };
    dismissedTableToolbars.set(editor, record);
  }

  return record;
}

function notifyDismissedTableToolbar(record: DismissedTableToolbarRecord) {
  for (const listener of record.listeners) {
    listener();
  }
}

function stopDismissedTableToolbarPress(record: DismissedTableToolbarRecord) {
  record.outsidePress = false;
  if (record.releaseTimer !== null) {
    globalThis.clearTimeout(record.releaseTimer);
    record.releaseTimer = null;
  }
  record.stopListeners?.();
  record.stopListeners = null;
}

function clearDismissedTableToolbar(editor: Editor, tableNodeKey?: NodeKey) {
  const record = dismissedTableToolbars.get(editor);

  if (!record || record.tableNodeKey === null) return;
  if (tableNodeKey !== undefined && record.tableNodeKey !== tableNodeKey) {
    return;
  }

  stopDismissedTableToolbarPress(record);
  record.stopCommit?.();
  record.stopCommit = null;
  record.tableNodeKey = null;
  notifyDismissedTableToolbar(record);
}

function setDismissedTableToolbar(
  editor: Editor,
  tableNodeKey: NodeKey,
  doc?: Document
) {
  const record = getDismissedTableToolbarRecord(editor);

  stopDismissedTableToolbarPress(record);
  record.stopCommit?.();
  record.tableNodeKey = tableNodeKey;
  record.outsidePress = Boolean(doc);
  record.stopCommit = editor.subscribeCommit(() => {
    if (record.outsidePress || record.tableNodeKey !== tableNodeKey) return;
    if (
      editor.plugin(TablePlugin).read.selection()?.tableKey !== tableNodeKey
    ) {
      clearDismissedTableToolbar(editor, tableNodeKey);
    }
  });
  notifyDismissedTableToolbar(record);

  if (!doc) return;

  const win = doc.defaultView;
  const listenerTarget = win ?? doc;
  const release = () => {
    record.stopListeners?.();
    record.stopListeners = null;

    // Outside side clicks run NodeSelectionDrag.finishGesture() on pointerup,
    // which briefly clears selection before placing the caret back in a cell.
    record.releaseTimer = globalThis.setTimeout(() => {
      record.releaseTimer = null;
      record.outsidePress = false;
      if (record.tableNodeKey !== tableNodeKey) return;
      if (
        editor.plugin(TablePlugin).read.selection()?.tableKey !== tableNodeKey
      ) {
        clearDismissedTableToolbar(editor, tableNodeKey);
      }
    }, 0);
  };

  listenerTarget.addEventListener('pointerup', release, true);
  listenerTarget.addEventListener('pointercancel', release, true);
  win?.addEventListener('blur', release);
  record.stopListeners = () => {
    listenerTarget.removeEventListener('pointerup', release, true);
    listenerTarget.removeEventListener('pointercancel', release, true);
    win?.removeEventListener('blur', release);
  };
}

function useTableToolbarDismissed(editor: Editor, tableNodeKey: NodeKey) {
  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        const record = getDismissedTableToolbarRecord(editor);

        record.listeners.add(onChange);

        return () => {
          record.listeners.delete(onChange);
        };
      },
      [editor]
    ),
    () => dismissedTableToolbars.get(editor)?.tableNodeKey === tableNodeKey,
    () => false
  );
}

function TableFloatingToolbarBase({
  children,
  handleMenuOpen = false,
  selected,
  tableNodeKey,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  handleMenuOpen?: boolean;
  selected: boolean;
  tableNodeKey: NodeKey;
}) {
  const editor = useEditor();
  const selectedCellCount = useEditorSelector((innerEditor) => {
    const view = innerEditor.plugin(TablePlugin).read.selection();

    return view?.tableKey === tableNodeKey ? view.cells.length : 0;
  });
  const authoredPreview = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );
  const dismissed = useTableToolbarDismissed(editor, tableNodeKey);
  const isInTable = !authoredPreview && (selected || selectedCellCount > 0);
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

  React.useEffect(() => {
    if (!isToolbarOpen) return undefined;

    const doc =
      barRef.current?.ownerDocument ??
      editor.api.dom.editable()?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);

    if (!doc) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      const NodeCtor = doc.defaultView?.Node ?? Node;

      if (
        ownedOverlayOpen &&
        (event.defaultPrevented ||
          Boolean(doc.querySelector(TABLE_TOOLBAR_MENU_SELECTOR)) ||
          (event.target instanceof NodeCtor && !event.target.isConnected))
      ) {
        return;
      }
      if (selectedCellCount > 1 && event.defaultPrevented) return;

      const returningFocus =
        doc.activeElement instanceof NodeCtor &&
        Boolean(barRef.current?.contains(doc.activeElement));

      setDismissedTableToolbar(editor, tableNodeKey);

      if (returningFocus) {
        editor.api.dom.focus();
      }
    };

    doc.addEventListener('keydown', onKeyDown);

    return () => {
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [
    barRef,
    editor,
    isToolbarOpen,
    ownedOverlayOpen,
    selectedCellCount,
    tableNodeKey,
  ]);

  React.useEffect(() => {
    if (!isInTable && !dismissed) return undefined;

    const doc =
      barRef.current?.ownerDocument ??
      editor.api.dom.editable()?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);

    if (!doc) return undefined;

    const listenerTarget = doc.defaultView ?? doc;

    const onPointerDown = (event: Event) => {
      const pointerEvent = event as PointerEvent;

      if (pointerEvent.button !== 0 || pointerEvent.ctrlKey) return;

      const NodeCtor = doc.defaultView?.Node ?? Node;
      const ElementCtor = doc.defaultView?.Element ?? Element;
      const targetNode = event.target instanceof NodeCtor ? event.target : null;

      if (!targetNode) return;

      const targetEl =
        targetNode instanceof ElementCtor
          ? targetNode
          : targetNode.parentElement;

      if (
        barRef.current?.contains(targetNode) ||
        ((ownedOverlayOpen || handleMenuOpen) &&
          Boolean(targetEl?.closest(TABLE_TOOLBAR_MENU_SELECTOR)))
      ) {
        return;
      }

      const tableNode = editor.read.nodes.get(tableNodeKey, {
        type: TablePlugin,
      })?.[0];
      const tableHostEl = tableNode
        ? editor.api.dom.resolveDOMNode(tableNode)
        : null;
      const tableEl =
        tableHostEl instanceof ElementCtor
          ? tableHostEl.querySelector('table')
          : null;

      const insideTable =
        Boolean(tableEl?.contains(targetNode)) ||
        (Boolean(tableHostEl?.contains(targetNode)) &&
          Boolean(targetEl?.closest(TABLE_INTERACTIVE_CHROME_SELECTOR)));

      if (insideTable) {
        clearDismissedTableToolbar(editor, tableNodeKey);
        return;
      }

      setDismissedTableToolbar(editor, tableNodeKey, doc);
    };

    // Capture on window so dismissal runs before NodeSelectionDrag's document capture stopPropagation.
    listenerTarget.addEventListener('pointerdown', onPointerDown, true);

    return () => {
      listenerTarget.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [
    barRef,
    dismissed,
    editor,
    handleMenuOpen,
    isInTable,
    ownedOverlayOpen,
    tableNodeKey,
  ]);

  return (
    <FloatingPopover open={isToolbarOpen} modal={false}>
      <FloatingPopoverAnchor element={children as React.ReactElement} />
      {isSingleCellToolbarOpen && (
        <TableFloatingToolbarContent
          {...props}
          barRef={barRef}
          onOverlayOpenChange={onOverlayOpenChange}
          singleCell
          tableNodeKey={tableNodeKey}
        />
      )}
      {isExpandedSelectionPending && (
        <DelayedExpandedSelectionTableFloatingToolbarContent
          {...props}
          barRef={barRef}
          onOverlayOpenChange={onOverlayOpenChange}
          tableNodeKey={tableNodeKey}
        />
      )}
    </FloatingPopover>
  );
}

function TableFloatingToolbar(
  props: React.ComponentProps<typeof FloatingPopoverContent> & {
    handleMenuOpen?: boolean;
    tableNodeKey: NodeKey;
  }
) {
  const selected = useElementSelected();

  return <TableFloatingToolbarBase {...props} selected={selected} />;
}

function DelayedExpandedSelectionTableFloatingToolbarContent(
  props: React.ComponentProps<typeof FloatingPopoverContent> & {
    barRef: React.RefObject<HTMLDivElement | null>;
    onOverlayOpenChange: (open: boolean) => void;
    tableNodeKey: NodeKey;
  }
) {
  const [isReady, setIsReady] = React.useState(false);

  React.useEffect(() => {
    const timeoutId = globalThis.setTimeout(() => {
      setIsReady(true);
    }, TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS);

    return () => {
      globalThis.clearTimeout(timeoutId);
    };
  }, []);

  if (!isReady) return null;

  return <TableFloatingToolbarContent {...props} />;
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
  const boldActive = useEditorSelector((innerEditor) => {
    const portal = innerEditor.plugin(BoldPlugin);

    return portal.installed && portal.read.isActive();
  });
  const italicActive = useEditorSelector((innerEditor) => {
    const portal = innerEditor.plugin(ItalicPlugin);

    return portal.installed && portal.read.isActive();
  });
  const underlineActive = useEditorSelector((innerEditor) => {
    const portal = innerEditor.plugin(UnderlinePlugin);

    return portal.installed && portal.read.isActive();
  });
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
  const element = useEditorSelector(
    (innerEditor) =>
      innerEditor.read.nodes.get(tableNodeKey, { type: TablePlugin })?.[0] ??
      null,
    { dependsOn: 'document' }
  );
  const gridLocked = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);

      if (!authored.installed) return false;
      const table = tableNodeKey
        ? innerEditor.read.nodes.get(tableNodeKey)?.[0]
        : undefined;

      return Boolean(table && authored.read.gridLocked(table));
    },
    { dependsOn: ['document', 'authored'] }
  );
  const lockState = useEditorSelector(
    (innerEditor) => readTableLockState(innerEditor, element),
    {
      dependsOn: ['document', 'selection'],
      equalityFn: tableLockStateEqual,
    }
  );
  const canMergeSelection = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.canMerge()
  );
  const canUnmergeSelection = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.canSplit()
  );
  const canSubdivideSelection = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.canSplit({ columns: 2 })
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

  if (!element) return null;

  const tableRtl = isElementRtl(editor.api.dom.resolveDOMNode(element));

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
                  lockState={lockState}
                  rtl={tableRtl}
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
                  editor.plugin(TablePlugin).update.remove({ at: element });
                  editor.api.dom.focus();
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
                    editor
                      .plugin(TablePlugin)
                      .update.insertRow({ before: true });
                    editor.api.dom.focus();
                  }}
                  tooltip="Insert row before"
                >
                  <ArrowUp />
                </ToolbarButton>
              )}
              {canInsertRowAfter && (
                <ToolbarButton
                  onClick={() => {
                    editor.plugin(TablePlugin).update.insertRow();
                    editor.api.dom.focus();
                  }}
                  tooltip="Insert row after"
                >
                  <ArrowDown />
                </ToolbarButton>
              )}
              {canDeleteRow && (
                <ToolbarButton
                  onClick={() => {
                    editor.plugin(TablePlugin).update.removeRow();
                    editor.api.dom.focus();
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
                    editor
                      .plugin(TablePlugin)
                      .update.insertColumn({ before: true });
                    editor.api.dom.focus();
                  }}
                  tooltip="Insert column before"
                >
                  {tableRtl ? <ArrowRight /> : <ArrowLeft />}
                </ToolbarButton>
              )}
              {canInsertColAfter && (
                <ToolbarButton
                  onClick={() => {
                    editor.plugin(TablePlugin).update.insertColumn();
                    editor.api.dom.focus();
                  }}
                  tooltip="Insert column after"
                >
                  {tableRtl ? <ArrowLeft /> : <ArrowRight />}
                </ToolbarButton>
              )}
              {canDeleteCol && (
                <ToolbarButton
                  onClick={() => {
                    editor.plugin(TablePlugin).update.removeColumn();
                    editor.api.dom.focus();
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
  const verticalAlign = useEditorSelector((innerEditor) => {
    const cells = innerEditor.plugin(TablePlugin).read.selection()?.cells ?? [];
    const first = cells[0]?.[0].verticalAlign ?? 'top';

    return cells.every(([cell]) => (cell.verticalAlign ?? 'top') === first)
      ? first
      : null;
  });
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
  lockState,
  rtl,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent> & {
  lockState: TableLockState;
  rtl: boolean;
}) {
  const editor = useEditor();
  const left = rtl ? 'right' : 'left';
  const right = rtl ? 'left' : 'right';
  const borderStates = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.borders()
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
const ROW_WITH_CONTROLS_CLASS =
  'group/row [&:hover>td>.editor-row-drag-handle]:opacity-100 data-[table-resizing=true]:[&>td>.editor-row-drag-handle]:opacity-0 data-editor-dragging:[&>:not(:first-child)]:opacity-50';
const ROW_NO_CONTROLS_CLASS =
  'group/row [&[style*="--tableRowMinHeight"]]:h-(--tableRowMinHeight) [&:hover>td>.editor-row-drag-handle]:opacity-100 data-[table-resizing=true]:[&>td>.editor-row-drag-handle]:opacity-0 data-editor-dragging:opacity-50';
const CONTROL_TD_CLASS =
  'relative z-51 w-4 max-w-4 min-w-4 p-0 select-none hover:[&>.editor-row-drag-handle]:opacity-100';
const CONTROL_TD_STICKY_CLASS =
  'relative z-51 w-4 max-w-4 min-w-4 p-0 select-none hover:[&>.editor-row-drag-handle]:opacity-100 sticky start-0 bg-background';
const ROW_DRAG_HANDLE_CLASS = cn(
  buttonVariants({ variant: 'outline' }),
  '-translate-y-1/2 absolute top-1/2 start-0 h-6 w-4 overflow-hidden p-0 text-muted-foreground has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0 cursor-grab active:cursor-grabbing editor-row-drag-handle opacity-0 transition-[opacity,background-color,border-color,color] duration-100 focus-visible:opacity-100 group-data-[editor-selected]/row:[@media(hover:none)]:opacity-100',
  'aria-expanded:border-editor-primary! aria-expanded:bg-editor-primary! aria-expanded:text-primary-foreground! aria-expanded:opacity-100 aria-expanded:hover:bg-editor-primary! aria-expanded:hover:text-primary-foreground!',
  'data-[table-row-selected=true]:border-editor-primary! data-[table-row-selected=true]:bg-editor-primary! data-[table-row-selected=true]:text-primary-foreground! data-[table-row-selected=true]:opacity-100 data-[table-row-selected=true]:hover:bg-editor-primary! data-[table-row-selected=true]:hover:text-primary-foreground!',
  'group-data-[table-row-selected=true]/row:border-editor-primary! group-data-[table-row-selected=true]/row:bg-editor-primary! group-data-[table-row-selected=true]/row:text-primary-foreground! group-data-[table-row-selected=true]/row:opacity-100 group-data-[table-row-selected=true]/row:hover:bg-editor-primary! group-data-[table-row-selected=true]/row:hover:text-primary-foreground!'
);

const CELL_SELECTION_OUTLINE_CLASS =
  "data-[table-cell-selected=true]:before:z-10 data-[table-cell-selected=true]:before:bg-editor-primary/8 data-[table-cell-selection-edges]:after:pointer-events-none data-[table-cell-selection-edges]:after:absolute data-[table-cell-selection-edges]:after:inset-0 data-[table-cell-selection-edges]:after:z-25 data-[table-cell-selection-edges]:after:box-border data-[table-cell-selection-edges]:after:border-editor-primary data-[table-cell-selection-edges]:after:content-[''] data-[table-cell-selection-edges~=top]:after:border-t-2 data-[table-cell-selection-edges~=bottom]:after:border-b-2 data-[table-cell-selection-edges~=start]:after:border-s-2 data-[table-cell-selection-edges~=end]:after:border-e-2";
const CELL_BASE_CLASS = `h-full overflow-visible border-none p-0 before:size-full before:absolute before:box-border before:select-none before:content-[''] group-data-[editor-page-break-start=true]/row:before:border-t group-data-[editor-page-break-start=true]/row:before:border-t-border ${CELL_SELECTION_OUTLINE_CLASS}`;
const CELL_DEFAULT_NORMAL_CLASS = `relative ${CELL_BASE_CLASS} bg-background before:border-b before:border-b-border before:border-e before:border-e-border`;
const CELL_DEFAULT_HEADER_CLASS = `relative ${CELL_BASE_CLASS} bg-muted/50 text-start font-medium *:m-0 before:border-b before:border-b-border before:border-e before:border-e-border`;
const CELL_STANDARD_EDGE_WITH_CONTROLS =
  'group-first/row:before:border-t group-first/row:before:border-t-border [[data-table-control-col]+&]:before:border-s [[data-table-control-col]+&]:before:border-s-border';
const CELL_STANDARD_EDGE_NO_CONTROLS =
  'group-first/row:before:border-t group-first/row:before:border-t-border first:before:border-s first:before:border-s-border';
const CELL_STANDARD_NORMAL_CONTROLS_CLASS = `${CELL_DEFAULT_NORMAL_CLASS} ${CELL_STANDARD_EDGE_WITH_CONTROLS}`;
const CELL_STANDARD_HEADER_CONTROLS_CLASS = `${CELL_DEFAULT_HEADER_CLASS} ${CELL_STANDARD_EDGE_WITH_CONTROLS}`;
const CELL_STANDARD_NORMAL_PLAIN_CLASS = `${CELL_DEFAULT_NORMAL_CLASS} ${CELL_STANDARD_EDGE_NO_CONTROLS}`;
const CELL_STANDARD_HEADER_PLAIN_CLASS = `${CELL_DEFAULT_HEADER_CLASS} ${CELL_STANDARD_EDGE_NO_CONTROLS}`;

export function TableRowElement({
  children,
  ...props
}: EditorElementProps<typeof TableRowPlugin>) {
  const rowNodeKey = props.attributes['data-editor-node-key'];
  const rowSize = props.element.height;
  const { rowSizeOverrides } = useTableResizeContext();
  const rowMinHeight =
    (typeof rowNodeKey === 'string'
      ? rowSizeOverrides.get(rowNodeKey)
      : undefined) ?? rowSize;
  const pageBreakHeight = useTableRowPageBreak(props.element);
  const { hasControls, onHandleMenuOpenChange, stickyColumn } =
    React.useContext(TablePresentationContext);

  return (
    <>
      {pageBreakHeight > 0 && (
        <tr
          aria-hidden="true"
          className="pointer-events-none"
          contentEditable={false}
          data-editor-page-gap-row="true"
          data-editor-root-chrome-ignore="true"
        >
          <td
            aria-hidden="true"
            style={{
              background: 'transparent',
              border: 'none',
              height: pageBreakHeight,
              padding: 0,
              pointerEvents: 'none',
            }}
          />
        </tr>
      )}
      <EditorElement
        {...props}
        as="tr"
        attributes={{
          ...props.attributes,
          ...(pageBreakHeight > 0
            ? { 'data-editor-page-break-start': 'true' }
            : {}),
        }}
        className={
          hasControls ? ROW_WITH_CONTROLS_CLASS : ROW_NO_CONTROLS_CLASS
        }
        style={
          {
            '--tableRowMinHeight': rowMinHeight
              ? `${rowMinHeight}px`
              : undefined,
          } as React.CSSProperties
        }
      >
        {hasControls && (
          <td
            className={
              stickyColumn ? CONTROL_TD_STICKY_CLASS : CONTROL_TD_CLASS
            }
            contentEditable={false}
            data-table-control-col=""
          >
            <RowDragHandle
              element={props.element}
              onMenuOpenChange={onHandleMenuOpenChange}
            />
          </td>
        )}
        {children}
      </EditorElement>
    </>
  );
}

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

const getCellInnerClassName = (
  compact: boolean,
  verticalAlign: string | undefined
) =>
  compact
    ? verticalAlign === 'middle'
      ? 'relative z-20 box-border h-full px-2.5 py-1 text-[13px] flex flex-col justify-center'
      : verticalAlign === 'bottom'
        ? 'relative z-20 box-border h-full px-2.5 py-1 text-[13px] flex flex-col justify-end'
        : 'relative z-20 box-border h-full px-2.5 py-1 text-[13px]'
    : verticalAlign === 'middle'
      ? 'relative z-20 box-border h-full px-3 py-2 flex flex-col justify-center'
      : verticalAlign === 'bottom'
        ? 'relative z-20 box-border h-full px-3 py-2 flex flex-col justify-end'
        : 'relative z-20 box-border h-full px-3 py-2';

const STANDARD_CELL_INNER_CLASS = 'relative z-20 box-border h-full px-3 py-2';
const STANDARD_CELL_INNER_STYLE = {
  minHeight: 'var(--tableRowMinHeight, 0px)',
};

function StandardTableCellElement({
  compact,
  hasControls,
  props,
}: {
  compact: boolean;
  hasControls: boolean;
  props: EditorElementProps<typeof TableCellPlugin>;
}) {
  const { element } = props;
  const isHeader = element.header === true;
  const { backgroundColor, verticalAlign } = element;
  let cellClassName: string;

  if (!backgroundColor && !verticalAlign) {
    cellClassName = hasControls
      ? isHeader
        ? CELL_STANDARD_HEADER_CONTROLS_CLASS
        : CELL_STANDARD_NORMAL_CONTROLS_CLASS
      : isHeader
        ? CELL_STANDARD_HEADER_PLAIN_CLASS
        : CELL_STANDARD_NORMAL_PLAIN_CLASS;
  } else {
    const parts: string[] = [
      'relative',
      CELL_BASE_CLASS,
      backgroundColor
        ? 'bg-(--cellBackground)'
        : isHeader
          ? 'bg-muted/50'
          : 'bg-background',
      'before:border-b before:border-b-border before:border-e before:border-e-border',
      hasControls
        ? CELL_STANDARD_EDGE_WITH_CONTROLS
        : CELL_STANDARD_EDGE_NO_CONTROLS,
    ];

    if (isHeader) parts.push('text-start font-medium *:m-0');
    if (verticalAlign === 'top') parts.push('align-top');
    else if (verticalAlign === 'middle') parts.push('align-middle');
    else if (verticalAlign === 'bottom') parts.push('align-bottom');
    cellClassName = parts.join(' ');
  }

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cellClassName}
      style={
        backgroundColor
          ? ({
              '--cellBackground': backgroundColor,
            } as React.CSSProperties)
          : undefined
      }
      attributes={{
        ...props.attributes,
        colSpan: 1,
        rowSpan: 1,
      }}
    >
      <div
        className={
          !compact && !verticalAlign
            ? STANDARD_CELL_INNER_CLASS
            : getCellInnerClassName(compact, verticalAlign)
        }
        style={STANDARD_CELL_INNER_STYLE}
      >
        {props.children}
      </div>
    </EditorElement>
  );
}

function DynamicTableCellElement({
  presentation,
  props,
}: {
  presentation: {
    borderless: boolean;
    compact: boolean;
    hasControls: boolean;
    leadingHeaderRows: number;
    stickyColumn: boolean;
    stickyHeader: boolean;
    striped: boolean;
  };
  props: EditorElementProps<typeof TableCellPlugin>;
}) {
  const editor = useEditor();
  const { element } = props;
  const isHeader = element.header === true;
  const {
    borderless,
    compact,
    hasControls,
    leadingHeaderRows,
    stickyColumn,
    stickyHeader,
    striped,
  } = presentation;
  // Borderless tables keep a faint dashed guide on hover so cells stay
  // findable while editing; explicit cell borders still draw solid.
  const showGuides = borderless && hasControls;

  const cellFlags = useElementSelector(TablePlugin, () => {
    const info = editor.plugin(TablePlugin).read.cell({ at: element });

    if (!info) {
      const fallbackColSpan = Math.min(element.colSpan ?? 1, 1023);
      const fallbackRowSpan = Math.min(element.rowSpan ?? 1, 1023);

      return (fallbackColSpan << 9) | (fallbackRowSpan << 20);
    }
    const isFirstCol = info.col === 0;
    const isFirstRow = info.row === 0;
    const bodyRowIndex = info.row - leadingHeaderRows;
    const isStripedCell =
      striped && !isHeader && bodyRowIndex >= 0 && bodyRowIndex % 2 === 1;
    const isFrozenCell = stickyColumn && isFirstCol;
    const isStuckHeaderCell =
      stickyHeader && isHeader && info.row < leadingHeaderRows;
    const resolvedColSpan = Math.min(
      info.colSpan ?? element.colSpan ?? 1,
      1023
    );
    const resolvedRowSpan = Math.min(
      info.rowSpan ?? element.rowSpan ?? 1,
      1023
    );

    return (
      (info.borders.bottom.width ? 1 : 0) |
      (info.borders.right.width ? 2 : 0) |
      (info.borders.left?.width ? 4 : 0) |
      (info.borders.top?.width ? 8 : 0) |
      (showGuides && isFirstCol ? 16 : 0) |
      (showGuides && isFirstRow ? 32 : 0) |
      (isStripedCell ? 64 : 0) |
      (isFrozenCell ? 128 : 0) |
      (isStuckHeaderCell ? 256 : 0) |
      (resolvedColSpan << 9) |
      (resolvedRowSpan << 20)
    );
  });
  const hasBottomBorder = (cellFlags & 1) !== 0;
  const hasRightBorder = (cellFlags & 2) !== 0;
  const hasLeftBorder = (cellFlags & 4) !== 0;
  const hasTopBorder = (cellFlags & 8) !== 0;
  const showLeftGuide = (cellFlags & 16) !== 0;
  const showTopGuide = (cellFlags & 32) !== 0;
  const isStriped = (cellFlags & 64) !== 0;
  const isFrozen = (cellFlags & 128) !== 0;
  const isStuckHeader = (cellFlags & 256) !== 0;
  const colSpan = (cellFlags >> 9) & 0x3_ff;
  const rowSpan = (cellFlags >> 20) & 0x3_ff;
  const { verticalAlign } = element;
  const isDefaultStandardCell =
    !isFrozen &&
    !isStuckHeader &&
    !element.backgroundColor &&
    !isStriped &&
    !verticalAlign &&
    hasBottomBorder &&
    hasRightBorder &&
    !hasLeftBorder &&
    !hasTopBorder &&
    !showGuides;

  let cellClassName: string;

  if (isDefaultStandardCell) {
    cellClassName = isHeader
      ? CELL_DEFAULT_HEADER_CLASS
      : CELL_DEFAULT_NORMAL_CLASS;
  } else {
    const parts: string[] = [
      isFrozen
        ? 'sticky print:relative'
        : isStuckHeader
          ? 'sticky [[data-editor-paged=true]_&]:relative print:relative'
          : 'relative',
      CELL_BASE_CLASS,
    ];

    if (isFrozen) parts.push(hasControls ? 'start-4' : 'start-0');
    if (isStuckHeader) {
      parts.push('top-0 [[data-editor-paged=true]_&]:top-auto print:top-auto');
    }
    if (isFrozen && isStuckHeader) {
      parts.push(
        'z-35 shadow-[inset_-1px_-1px_0_var(--border)] rtl:shadow-[inset_1px_-1px_0_var(--border)]'
      );
    } else if (isStuckHeader) {
      parts.push('z-30 shadow-[inset_0_-1px_0_var(--border)]');
    } else if (isFrozen) {
      parts.push(
        'z-25 shadow-[inset_-1px_0_0_var(--border)] rtl:shadow-[inset_1px_0_0_var(--border)]'
      );
    }
    if (element.backgroundColor) {
      parts.push('bg-(--cellBackground)');
    } else if (isHeader) {
      parts.push(isFrozen || isStuckHeader ? 'bg-muted' : 'bg-muted/50');
    } else if (isStriped) {
      parts.push(
        isFrozen
          ? 'bg-[color-mix(in_oklab,var(--muted)_30%,var(--background))]'
          : 'bg-muted/30'
      );
    } else {
      parts.push('bg-background');
    }
    if (isHeader) parts.push('text-start font-medium *:m-0');
    if (verticalAlign === 'top') parts.push('align-top');
    else if (verticalAlign === 'middle') parts.push('align-middle');
    else if (verticalAlign === 'bottom') parts.push('align-bottom');

    if (hasBottomBorder) {
      parts.push('before:border-b before:border-b-border');
    } else if (showGuides) {
      parts.push(
        'group-hover/table:before:border-b group-hover/table:before:border-b-border/40 group-hover/table:before:[border-bottom-style:dashed]'
      );
    }
    if (hasRightBorder) {
      parts.push('before:border-e before:border-e-border');
    } else if (showGuides) {
      parts.push(
        'group-hover/table:before:border-e group-hover/table:before:border-e-border/40 group-hover/table:before:[border-inline-end-style:dashed]'
      );
    }
    if (hasLeftBorder) {
      parts.push('before:border-s before:border-s-border');
    } else if (showLeftGuide) {
      parts.push(
        'group-hover/table:before:border-s group-hover/table:before:border-s-border/40 group-hover/table:before:[border-inline-start-style:dashed]'
      );
    }
    if (hasTopBorder) {
      parts.push('before:border-t before:border-t-border');
    } else if (showTopGuide) {
      parts.push(
        'group-hover/table:before:border-t group-hover/table:before:border-t-border/40 group-hover/table:before:[border-top-style:dashed]'
      );
    }

    cellClassName = parts.join(' ');
  }

  const innerCellClassName = getCellInnerClassName(compact, verticalAlign);

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cellClassName}
      style={
        element.backgroundColor
          ? ({
              '--cellBackground': element.backgroundColor,
            } as React.CSSProperties)
          : undefined
      }
      attributes={{
        ...props.attributes,
        colSpan,
        'data-table-col': isFrozen ? '0' : undefined,
        rowSpan,
      }}
    >
      <div
        className={innerCellClassName}
        style={rowSpan === 1 ? STANDARD_CELL_INNER_STYLE : undefined}
      >
        {props.children}
      </div>
    </EditorElement>
  );
}

export function TableCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const presentation = React.useContext(TablePresentationContext);

  if (!presentation.needsCellSelector) {
    return (
      <StandardTableCellElement
        compact={presentation.compact}
        hasControls={presentation.hasControls}
        props={props}
      />
    );
  }

  return <DynamicTableCellElement presentation={presentation} props={props} />;
}

const CELL_PASSIVE_BASE_CLASS = `relative box-border h-full overflow-visible border-none px-3 py-2 align-top before:pointer-events-none before:inset-0 before:size-full before:absolute before:box-border before:select-none before:content-[''] group-data-[editor-page-break-start=true]/row:before:border-t group-data-[editor-page-break-start=true]/row:before:border-t-border ${CELL_SELECTION_OUTLINE_CLASS}`;
const CELL_PASSIVE_NORMAL_CLASS = `${CELL_PASSIVE_BASE_CLASS} bg-background before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;
const CELL_PASSIVE_HEADER_CLASS = `${CELL_PASSIVE_BASE_CLASS} bg-muted/50 text-start font-medium *:m-0 before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;

const TABLE_PASSIVE_CONTAINER_BASE_CLASS =
  'overflow-x-auto -ms-4 pe-7 pt-5 pb-7 data-[table-density=compact]:[&_:is(td,th)]:px-2.5 data-[table-density=compact]:[&_:is(td,th)]:py-1 data-[table-density=compact]:[&_:is(td,th)]:text-[13px] data-[table-striped=true]:[&_tbody_tr:not([data-editor-page-gap-row=true]):nth-child(even)_td:not([style*="--cellBackground"])]:bg-muted/30 data-[table-sticky-header=true]:max-h-[480px] data-[table-sticky-header=true]:overflow-y-auto data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:max-h-none data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:overflow-y-visible data-[table-sticky-header=true]:print:max-h-none data-[table-sticky-header=true]:print:overflow-y-visible data-[table-sticky-header=true]:[&_th]:sticky data-[table-sticky-header=true]:[&_th]:top-0 data-[table-sticky-header=true]:[&_th]:z-30 data-[table-sticky-header=true]:[&_th]:bg-muted data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_th]:static data-[table-sticky-header=true]:print:[&_th]:static data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:sticky data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:start-0 data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:z-25 data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:shadow-[inset_-1px_0_0_var(--border)] data-[table-sticky-column=true]:rtl:[&_tr:not([data-editor-page-gap-row=true])>:is(td,th):first-child]:shadow-[inset_1px_0_0_var(--border)] data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>td:first-child:not([style*="--cellBackground"])]:bg-background data-[table-sticky-column=true]:[&_tr:not([data-editor-page-gap-row=true])>th:first-child:not([style*="--cellBackground"])]:bg-muted data-[table-border-style=none]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-border/40 data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-dashed data-[table-border-style=horizontal]:[&_:is(td,th)]:before:border-x-transparent data-[table-border-style=outer]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=outer]:[&_table]:border data-[table-border-style=outer]:[&_table]:border-border data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node-key]]:before:z-10 data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node-key]]:before:bg-(--node-selection-tint) data-[table-expanded-selection=true]:[&_*::selection]:bg-transparent data-[multi-row-selection=true]:[&_.editor-row-drag-handle:not([aria-expanded=true])]:hidden';

function PassiveTableElement(props: EditorElementProps<typeof TablePlugin>) {
  const {
    borderStyle,
    density,
    layout,
    marginLeft,
    stickyColumn,
    stickyHeader,
    striped,
  } = props.element;
  const layoutClass =
    layout === 'wide'
      ? 'md:-ms-14 md:-me-10 lg:-ms-20 lg:-me-16'
      : layout === 'full'
        ? 'md:-ms-20 md:-me-16 lg:-ms-32 lg:-me-28'
        : undefined;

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
      className={
        layoutClass
          ? `${TABLE_PASSIVE_CONTAINER_BASE_CLASS} ${layoutClass}`
          : TABLE_PASSIVE_CONTAINER_BASE_CLASS
      }
      style={marginLeft ? { paddingInlineStart: marginLeft } : undefined}
    >
      <div
        className="group/table relative w-full ps-4 [&:hover_[data-table-extend-bar]]:opacity-100 [&:hover_[data-table-overlay]_:is([data-table-column-handle],[data-table-insert-line])]:opacity-100"
        data-table-wrapper="true"
      >
        <table
          className="me-0 table h-px w-full table-fixed border-collapse"
          data-editor-repeat-header-rows={
            stickyHeader === true ? 'true' : undefined
          }
          data-table-passive="true"
        >
          <tbody className="min-w-full">{props.children}</tbody>
        </table>
      </div>
    </EditorElement>
  );
}

function PassiveTableRowElement(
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

function buildPassiveCellClassName(
  element: EditorElementProps<typeof TableCellPlugin>['element']
) {
  const isHeader = element.header === true;
  const { backgroundColor, borders, verticalAlign } = element;

  if (!backgroundColor && !verticalAlign && !borders) {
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
        : 'bg-background',
    isHeader && 'text-start font-medium *:m-0',
    verticalAlign === 'middle'
      ? 'align-middle'
      : verticalAlign === 'bottom'
        ? 'align-bottom'
        : false,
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

function PassiveTableCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const { element } = props;
  const isHeader = element.header === true;
  const { backgroundColor, colSpan, rowSpan } = element;

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      attributes={{
        ...props.attributes,
        ...(colSpan && colSpan > 1 ? { colSpan } : {}),
        ...(rowSpan && rowSpan > 1 ? { rowSpan } : {}),
      }}
      className={buildPassiveCellClassName(element)}
      style={
        backgroundColor
          ? ({ '--cellBackground': backgroundColor } as React.CSSProperties)
          : undefined
      }
    >
      {props.children}
    </EditorElement>
  );
}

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

function ActivePassiveTableControls({
  initialHoveredRowKey,
  tableEl,
  tableNodeKey,
  wrapperEl,
}: {
  initialHoveredRowKey: NodeKey | null;
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const authoredPreview = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );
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

  const element = useEditorSelector(
    (innerEditor) =>
      innerEditor.read.nodes.get(tableNodeKey, { type: TablePlugin })?.[0],
    { dependsOn: 'document' }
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

  const isTableSelected = useEditorSelector((innerEditor) => {
    const view = innerEditor.plugin(TablePlugin).read.selection();

    return view?.tableKey === tableNodeKey;
  });

  const selectedRowKey = useEditorSelector((innerEditor) => {
    const tableApi = innerEditor.plugin(TablePlugin);
    const view = tableApi.read.selection();

    if (
      !view?.rectangular ||
      view.tableKey !== tableNodeKey ||
      view.cells.length === 0
    ) {
      return null;
    }
    if (
      innerEditor.read.selection.nodeMode() !== null &&
      innerEditor.read.selection
        .nodes()
        .every(([, path]) => path.length === view.table[1].length)
    ) {
      return null;
    }
    if (view.bounds.minRow !== view.bounds.maxRow || view.bounds.minCol !== 0) {
      return null;
    }
    const tableNode = view.table[0];
    const colCount = tableApi.api.columnWidths(tableNode).length;

    if (colCount <= 0 || view.bounds.maxCol !== colCount - 1) {
      return null;
    }
    const rowNode = tableNode.children[view.bounds.minRow];

    return ElementApi.isElement(rowNode) ? innerEditor.key(rowNode) : null;
  });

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
  const hasAllExplicitWidths =
    resolvedWidths.length > 0 &&
    resolvedWidths.every(
      (_, index) =>
        defaultTableWidth !== null ||
        (typeof element.columnWidths?.[index] === 'number' &&
          element.columnWidths[index] > 0)
    );
  const expanded = element.layout === 'wide' || element.layout === 'full';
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

  const overlayContent = (
    <div
      className="pointer-events-none absolute inset-0 z-40"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
    >
      <TableControls
        controlColumnWidth={0}
        deferColumnResize={deferColumnResize}
        element={element}
        fitContent={hasAllExplicitWidths && !expanded}
        hasStoredColumnWidths={hasStoredColumnWidths}
        tableNodeKey={tableNodeKey}
        tableRef={tableRef}
        wrapperRef={wrapperRef}
        onMenuOpenChange={setColumnMenuOpen}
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
          restoreCommittedResizeDom();
        }}
        onResizeStart={() => {
          setIsResizing(true);
        }}
      >
        {null}
      </TableControls>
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
              setMenuOpenRowKey(nextOpen ? activeRowKey : null);
            }}
          />
        </div>
      )}
    </div>
  );

  return createPortal(
    <TableFloatingToolbarBase
      handleMenuOpen={handleMenuOpen}
      selected={isTableSelected}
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
  tableNodeKey,
  wrapperEl,
}: {
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}) {
  const readOnly = useEditorReadOnly();
  const authoredPreview = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );

  if (readOnly || authoredPreview) return null;

  return createPortal(
    <TableFloatingToolbarBase selected tableNodeKey={tableNodeKey}>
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
      const stopCommit = editor.subscribeCommit(onStoreChange);
      const root = editor.api.dom.root();
      const observer =
        root && typeof MutationObserver !== 'undefined'
          ? new MutationObserver(onStoreChange)
          : null;

      if (root && observer) {
        observer.observe(root, { childList: true, subtree: true });
      }

      return () => {
        stopCommit();
        observer?.disconnect();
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

function isPassiveColgroupMutation(
  records: readonly MutationRecord[]
): boolean {
  for (const record of records) {
    if (
      record.target instanceof Element &&
      record.target.tagName === 'COLGROUP'
    ) {
      continue;
    }
    const isColgroupNode = (node: Node) =>
      node instanceof Element &&
      (node.getAttribute('data-table-passive-colgroup') === 'true' ||
        node.tagName === 'COL');

    if (
      ![...record.addedNodes].every(isColgroupNode) ||
      ![...record.removedNodes].every(isColgroupNode)
    ) {
      return false;
    }
  }

  return true;
}

function TableActiveOverlay() {
  const editor = useEditor();
  const defaultTableWidth = usePluginStore(
    TablePlugin,
    (state) => state.defaultTableWidth
  );
  const selectedTableKey = useEditorSelector(
    (innerEditor) =>
      innerEditor.plugin(TablePlugin).read.selection()?.tableKey ?? null
  );
  const [hovered, setHovered] = React.useState<{
    initialHoveredRowKey: NodeKey | null;
    tableNodeKey: NodeKey;
  } | null>(null);
  const selectedLive = usePassiveTableDom(editor, selectedTableKey);
  const hoveredDom = usePassiveTableDom(editor, hovered?.tableNodeKey ?? null);

  React.useLayoutEffect(() => {
    const root = editor.api.dom.root();

    if (!root) return undefined;
    const tableApi = editor.plugin(TablePlugin).api;
    const liveTables = root.getElementsByTagName('table');

    const syncTables = () => {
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
          !hasExistingColgroup
        ) {
          continue;
        }
        syncPassiveTableColumnWidths(
          tableEl,
          wrapperEl,
          element,
          tableApi.columnWidths(element),
          defaultTableWidth
        );
      }
    };

    syncTables();

    const stopCommit = editor.subscribeCommit(({ changed }) => {
      if (!changed.has('document')) return;
      syncTables();
    });
    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            if (liveTables.length === 0) return;
            if (isPassiveColgroupMutation(records)) return;
            syncTables();
          })
        : null;

    observer?.observe(root, { childList: true, subtree: true });

    return () => {
      stopCommit();
      observer?.disconnect();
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

      if (!tableEl || !root.contains(tableEl)) return;
      const wrapperEl = tableEl.closest<HTMLDivElement>(
        '[data-table-wrapper="true"]'
      );
      const hostEl = wrapperEl?.closest<HTMLElement>('[data-editor-node-key]');
      const tableNodeKey = hostEl?.getAttribute(
        'data-editor-node-key'
      ) as NodeKey | null;

      if (!wrapperEl || !tableNodeKey) return;
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key]'
      );
      const initialHoveredRowKey =
        rowEl && tableEl.contains(rowEl)
          ? (rowEl.getAttribute('data-editor-node-key') as NodeKey | null)
          : null;

      setHovered((prev) =>
        prev?.tableNodeKey === tableNodeKey
          ? prev
          : { initialHoveredRowKey, tableNodeKey }
      );
    };

    const handleMouseDown = (event: MouseEvent) => {
      const { target } = event;

      if (!(target instanceof Element)) return;
      if (!target.closest('table[data-table-passive="true"]')) return;
      if (
        (editor.plugin(TablePlugin).read.selection()?.cells.length ?? 0) > 1
      ) {
        editor.update.selection.collapse();
      }
    };

    root.addEventListener('pointerover', handlePointerOver, { passive: true });
    root.addEventListener('mousedown', handleMouseDown);

    return () => {
      root.removeEventListener('pointerover', handlePointerOver);
      root.removeEventListener('mousedown', handleMouseDown);
    };
  }, [editor]);

  const active =
    hovered && hoveredDom
      ? {
          initialHoveredRowKey: hovered.initialHoveredRowKey,
          tableEl: hoveredDom.tableEl,
          tableNodeKey: hoveredDom.tableNodeKey,
          wrapperEl: hoveredDom.wrapperEl,
        }
      : selectedLive
        ? {
            initialHoveredRowKey: null,
            tableEl: selectedLive.tableEl,
            tableNodeKey: selectedLive.tableNodeKey,
            wrapperEl: selectedLive.wrapperEl,
          }
        : null;
  const separateSelectedToolbar =
    selectedLive && active?.tableNodeKey !== selectedLive.tableNodeKey;

  return (
    <>
      {active && (
        <ActivePassiveTableControls
          key={active.tableNodeKey}
          initialHoveredRowKey={active.initialHoveredRowKey}
          tableEl={active.tableEl}
          tableNodeKey={active.tableNodeKey}
          wrapperEl={active.wrapperEl}
        />
      )}
      {separateSelectedToolbar && (
        <PassiveSelectedTableToolbar
          key={`toolbar:${selectedLive.tableNodeKey}`}
          tableNodeKey={selectedLive.tableNodeKey}
          wrapperEl={selectedLive.wrapperEl}
        />
      )}
    </>
  );
}

export const TableKit = [
  TablePlugin.configure({
    component: PassiveTableElement,
    initialState: { defaultTableWidth: null },
    slots: { afterEditable: TableActiveOverlay },
  }),
  TableRowPlugin.configure({ component: PassiveTableRowElement }),
  TableCellPlugin.configure({ component: PassiveTableCellElement }),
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
