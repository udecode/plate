'use client';

import { cn } from 'cn';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BetweenVerticalEndIcon,
  BetweenVerticalStartIcon,
  Columns3Icon,
  CombineIcon,
  EraserIcon,
  Grid2X2Icon,
  GripHorizontal,
  GripVertical,
  PaintBucketIcon,
  Rows3Icon,
  SquareSplitHorizontalIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import type { NodeKey } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import { useTableRowPageBreak } from 'platejs/pagination/react';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElement,
  useElementSelected,
  useFocusedLast,
  useElementSelector,
  usePath,
  usePluginStore,
} from 'platejs/react';
import type {
  TableCellInfo,
  TableResize,
  TableResizeTarget,
} from 'platejs/table';
import {
  type TableResizeHandle,
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
  useTableResize,
} from 'platejs/table/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  HandleActionsMenu,
  startBlockDrag,
} from '@/registry/components/editor/dnd';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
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

import {
  ColorDropdownMenuItems,
  DEFAULT_COLORS,
} from './font-color-toolbar-button';

type TableResizeContextValue = {
  hasMultiRowSelection: boolean;
  rowSizeOverrides: Map<number, number>;
};

type TableEdgeTarget = {
  cell: HTMLTableCellElement;
  colAtStart: boolean;
  gripCol: number | null;
  rowAtStart: boolean;
};

const TABLE_CONTROL_COLUMN_WIDTH = 16;

const TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT = 1200;

const TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS = 150;

// How far from a cell border the pointer still grabs that border, from either side.
const TABLE_RESIZE_EDGE = 8;

const TABLE_RESIZE_STEP = 16;

const TABLE_CELL_SELECTOR =
  'td[data-editor-node-key], th[data-editor-node-key]';

const TableResizeContext = React.createContext<TableResizeContextValue | null>(
  null
);

function useTableResizeContext() {
  const context = React.useContext(TableResizeContext);

  if (!context) {
    throw new Error('TableResizeContext is missing');
  }

  return context;
}

const isRtlTable = (table: HTMLElement) =>
  table.ownerDocument.defaultView?.getComputedStyle(table).direction === 'rtl';

const contentRows = (table: HTMLTableElement) =>
  Array.from(table.rows).filter(
    (row) => !row.hasAttribute('data-editor-root-chrome-ignore')
  );

const sumWidths = (widths: readonly number[], end: number) =>
  widths.slice(0, end).reduce((total, width) => total + width, 0);

const paintIndicator = (
  ref: React.RefObject<HTMLDivElement | null>,
  offset: number | null
) => {
  const indicator = ref.current;

  if (!indicator) return;
  indicator.style.display = offset === null ? 'none' : 'block';
  if (offset === null) indicator.style.removeProperty('left');
  else indicator.style.left = `${offset}px`;
};

// Indicators sit in the table wrapper, so a logical offset mirrors against its width.
const paintLogicalIndicator = (
  ref: React.RefObject<HTMLDivElement | null>,
  table: HTMLTableElement | null,
  logicalOffset: number | null
) => {
  const wrapper = ref.current?.parentElement;

  paintIndicator(
    ref,
    logicalOffset !== null && table && wrapper && isRtlTable(table)
      ? wrapper.clientWidth - logicalOffset
      : logicalOffset
  );
};

const placeBox = (
  element: HTMLElement | null,
  box: Partial<Record<'height' | 'left' | 'top' | 'width', number>> | null
) => {
  if (!element) return;
  if (!box) {
    element.style.display = 'none';
    return;
  }
  element.style.display = 'block';
  for (const [side, value] of Object.entries(box)) {
    element.style.setProperty(side, `${value}px`);
  }
};

export function TableElement(props: EditorElementProps<typeof TablePlugin>) {
  const { children } = props;
  const editor = useEditor();
  const { api } = editor.plugin(TablePlugin);
  const readOnly = useEditorReadOnly();
  const blockSelected = useElementSelected({ mode: 'node' });
  const hasControls = !readOnly;
  const controlColumnWidth = hasControls ? TABLE_CONTROL_COLUMN_WIDTH : 0;
  const dragIndicatorRef = React.useRef<HTMLDivElement>(null);
  const hoverIndicatorRef = React.useRef<HTMLDivElement>(null);
  const tableRef = React.useRef<HTMLTableElement>(null);
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const activeRowElementRef = React.useRef<HTMLTableRowElement | null>(null);
  const [colSizeOverrides, setColSizeOverrides] = React.useState(
    new Map<number, number>()
  );
  const [rowSizeOverrides, setRowSizeOverrides] = React.useState(
    new Map<number, number>()
  );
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
  const columnWidths = React.useMemo(
    () =>
      baseColSizes.map((width, index) => colSizeOverrides.get(index) ?? width),
    [baseColSizes, colSizeOverrides]
  );
  const deferColumnResize =
    columnWidths.length * (props.element.children?.length ?? 0) >
    TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT;
  const tableNodeKey = props.editor.key(props.element);
  const hasExpandedCellSelection = useEditorSelector((innerEditor) => {
    const view = innerEditor.plugin(TablePlugin).read.selection();

    return Boolean(view?.tableKey === tableNodeKey && view.cells.length > 1);
  });
  const hasMultiRowSelection = useEditorSelector((innerEditor) => {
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
    paintIndicator(dragIndicatorRef, null);
    paintIndicator(hoverIndicatorRef, null);
    setColSizeOverrides(new Map());
    setRowSizeOverrides(new Map());
  };
  const previewResize = (resize: TableResize) => {
    if (resize.rowIndex !== undefined) {
      const { height, rowIndex } = resize;

      setRowSizeOverrides((overrides) =>
        new Map(overrides).set(rowIndex, height)
      );
      return;
    }

    const first = resize.columns[0];

    paintLogicalIndicator(
      deferColumnResize ? dragIndicatorRef : hoverIndicatorRef,
      tableRef.current,
      controlColumnWidth + sumWidths(baseColSizes, first.colIndex) + first.width
    );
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
      setRowSizeOverrides(
        new Map(
          rows.map((row, index) => [index, row.getBoundingClientRect().height])
        )
      );
    }
    paintIndicator(hoverIndicatorRef, null);
    paintLogicalIndicator(
      deferColumnResize ? dragIndicatorRef : hoverIndicatorRef,
      table,
      controlColumnWidth + sumWidths(baseColSizes, handle.colIndex + 1)
    );
  };
  const tableResizeContext = React.useMemo(
    () => ({ hasMultiRowSelection, rowSizeOverrides }),
    [hasMultiRowSelection, rowSizeOverrides]
  );
  const tableStyle = React.useMemo(
    () => ({
      width: `${sumWidths(columnWidths, columnWidths.length) + controlColumnWidth}px`,
    }),
    [controlColumnWidth, columnWidths]
  );

  const table = (
    <>
      <div
        ref={dragIndicatorRef}
        className="pointer-events-none absolute inset-y-0 z-36 hidden w-[3px] [translate:-1.5px_0] bg-ring/70"
        contentEditable={false}
      />
      <div
        ref={hoverIndicatorRef}
        className="pointer-events-none absolute inset-y-0 z-35 hidden w-[3px] [translate:-1.5px_0] bg-ring/80"
        contentEditable={false}
      />
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- [P0 behavior-boundary] A new table interaction collapses the prior expanded cell selection. */}
      <table
        ref={tableRef}
        className={cn(
          'me-0 ms-px table h-px table-fixed border-collapse',
          blockSelected &&
            '[&_:is(td,th)[data-editor-node-key]]:before:z-10 [&_:is(td,th)[data-editor-node-key]]:before:bg-(--node-selection-tint)',
          hasExpandedCellSelection && '[&_*::selection]:bg-transparent'
        )}
        style={tableStyle}
        onMouseDown={() => {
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
                style={{
                  maxWidth: TABLE_CONTROL_COLUMN_WIDTH,
                  minWidth: TABLE_CONTROL_COLUMN_WIDTH,
                  width: TABLE_CONTROL_COLUMN_WIDTH,
                }}
              />
            )}
            {columnWidths.map((colSize, index) => (
              <col
                key={index}
                style={{
                  maxWidth: colSize,
                  minWidth: colSize,
                  width: colSize,
                }}
              />
            ))}
          </colgroup>
        )}
        <tbody className="min-w-full">{children}</tbody>
      </table>
    </>
  );

  const content = (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-node-selection-highlight': 'self',
      }}
      className={cn('overflow-x-auto py-5', hasControls && '-ms-4')}
      style={{ paddingInlineStart: marginLeft }}
    >
      <TableResizeContext value={tableResizeContext}>
        {hasControls ? (
          <TableControls
            columnWidths={columnWidths}
            controlColumnWidth={controlColumnWidth}
            dragIndicatorRef={dragIndicatorRef}
            element={props.element}
            hoverIndicatorRef={hoverIndicatorRef}
            rowSizeOverrides={rowSizeOverrides}
            tableNodeKey={tableNodeKey}
            tableRef={tableRef}
            wrapperRef={wrapperRef}
            onResize={previewResize}
            onResizeEnd={clearResize}
            onResizeStart={startResizePreview}
          >
            {table}
          </TableControls>
        ) : (
          <div ref={wrapperRef} className="relative w-fit">
            {table}
          </div>
        )}
      </TableResizeContext>
    </EditorElement>
  );

  if (readOnly) {
    return content;
  }

  return <TableFloatingToolbar>{content}</TableFloatingToolbar>;
}

function TableControls({
  children,
  columnWidths,
  controlColumnWidth,
  dragIndicatorRef,
  element,
  hoverIndicatorRef,
  rowSizeOverrides,
  tableNodeKey,
  tableRef,
  wrapperRef,
  onResize,
  onResizeEnd,
  onResizeStart,
}: {
  children: React.ReactNode;
  columnWidths: readonly number[];
  controlColumnWidth: number;
  dragIndicatorRef: React.RefObject<HTMLDivElement | null>;
  element: EditorElementProps<typeof TablePlugin>['element'];
  hoverIndicatorRef: React.RefObject<HTMLDivElement | null>;
  rowSizeOverrides: Map<number, number>;
  tableNodeKey: NodeKey;
  tableRef: React.RefObject<HTMLTableElement | null>;
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  onResize: (resize: TableResize) => void;
  onResizeEnd: () => void;
  onResizeStart: (handle: TableResizeHandle) => void;
}) {
  const editor = useEditor();
  const authored = editor.plugin(AuthoredPlugin).installed
    ? editor.plugin(AuthoredPlugin).read
    : null;
  const authoredView = useEditorSelector(
    (current) => {
      const currentAuthored = current.plugin(AuthoredPlugin);

      return currentAuthored.installed ? currentAuthored.read.view() : null;
    },
    { dependsOn: 'authored' }
  );
  const authoredPreview = authoredView !== null && 'preview' in authoredView;
  const suggesting =
    authoredView !== null &&
    'intent' in authoredView &&
    authoredView.intent === 'propose';
  const gridLocked = useEditorSelector((innerEditor) => {
    const table = innerEditor.read.nodes.get(tableNodeKey)?.[0];

    return Boolean(table && authored?.gridLocked(table));
  });
  const selectedCellKey = useEditorSelector((innerEditor) => {
    const view = innerEditor.plugin(TablePlugin).read.selection();

    return view?.tableKey === tableNodeKey ? view.focus : null;
  });
  const rowsResizable = !gridLocked && !authoredPreview;
  const columnsResizable = rowsResizable && !suggesting;
  const [columnMenu, setColumnMenu] = React.useState<{
    anchor: { colOffset: number; key: NodeKey } | null;
    canDelete: boolean;
    canInsertAfter: boolean;
    canInsertBefore: boolean;
    colIndex: number;
    next: boolean;
    previous: boolean;
    rtl: boolean;
  } | null>(null);
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const columnResizeRef = React.useRef<HTMLDivElement>(null);
  const rowResizeRef = React.useRef<HTMLDivElement>(null);
  const columnHandleRef = React.useRef<HTMLDivElement>(null);
  const activeRef = React.useRef<TableEdgeTarget | null>(null);
  const placedRef = React.useRef<{
    colIndex: number;
    columnX: number;
    gripCol: number;
    rowIndex: number;
  } | null>(null);
  const cellInfoRef = React.useRef<{
    cell: HTMLTableCellElement;
    element: typeof element;
    info: TableCellInfo | null;
  } | null>(null);
  const columnDragRef = React.useRef<{
    admitted: boolean;
    dragging: boolean;
    from: number;
    fromAnchor: { colOffset: number; key: NodeKey } | null;
    locked: boolean;
    pointerId: number;
    startX: number;
    to: number;
  } | null>(null);
  const clearHeldRef = React.useRef<(() => void) | null>(null);
  const focusWithinRef = React.useRef(false);
  const heldRef = React.useRef(false);
  const pointerInsideRef = React.useRef(false);
  const resizingRef = React.useRef(false);
  const suppressClickRef = React.useRef(false);

  React.useEffect(
    () => () => {
      clearHeldRef.current?.();
      clearHeldRef.current = null;
    },
    []
  );

  const isOwnTarget = (target: Element | null) =>
    target?.closest('[data-table-wrapper="true"]') === wrapperRef.current;

  const readCell = (cell: HTMLTableCellElement) => {
    const node = editor.api.dom.resolveNode(cell);
    const path = node ? editor.read.nodes.path(node) : null;

    return path ? editor.plugin(TablePlugin).read.cell({ at: path }) : null;
  };

  const cellInfo = (cell: HTMLTableCellElement) => {
    const cached = cellInfoRef.current;

    if (cached?.cell === cell && cached.element === element) {
      return cached.info;
    }
    const info = readCell(cell);

    cellInfoRef.current = { cell, element, info };

    return info;
  };
  const ownedCell = (target: Element | null) => {
    if (!isOwnTarget(target)) return null;
    const cell = target?.closest<HTMLTableCellElement>(TABLE_CELL_SELECTOR);

    return cell && cell.closest('table') === tableRef.current ? cell : null;
  };
  const columnOffset = (index: number) =>
    controlColumnWidth + sumWidths(columnWidths, index);
  const columnAt = (clientX: number) => {
    const table = tableRef.current;

    if (!table || columnWidths.length === 0) return null;
    const rect = table.getBoundingClientRect();
    const offset =
      (isRtlTable(table) ? rect.right - clientX : clientX - rect.left) -
      controlColumnWidth;
    let end = 0;

    for (const [index, width] of columnWidths.entries()) {
      end += width;
      if (offset < end) return index;
    }

    return columnWidths.length - 1;
  };
  const columnCells = (colIndex: number) => {
    const table = tableRef.current;

    if (!table) return [];
    const rect = table.getBoundingClientRect();
    const middle = columnOffset(colIndex) + (columnWidths[colIndex] ?? 0) / 2;
    const x = isRtlTable(table) ? rect.right - middle : rect.left + middle;

    return Array.from(
      table.querySelectorAll<HTMLTableCellElement>(TABLE_CELL_SELECTOR)
    ).filter((cell) => {
      if (cell.closest('table') !== table) return false;
      const cellRect = cell.getBoundingClientRect();

      return cellRect.left <= x && x < cellRect.right;
    });
  };
  const columnCellPaths = (colIndex: number) =>
    columnCells(colIndex).flatMap((cell) => {
      const node = editor.api.dom.resolveNode(cell);
      const path = node ? editor.read.nodes.path(node) : null;

      return path ? [path] : [];
    });
  // A lock on the table, or around or inside one of this column's cells, keeps
  // the column in place.
  const isColumnLocked = (colIndex: number) => {
    const lock = editor.plugin(BaseLockPlugin);

    return (
      lock.installed &&
      (lock.read.isLocked(tableNodeKey) ||
        columnCellPaths(colIndex).some((path) =>
          lock.read.containsLocked(path)
        ))
    );
  };
  const columnCellEntries = (colIndex: number) =>
    columnCellPaths(colIndex).flatMap((path) => {
      const info = editor.plugin(TablePlugin).read.cell({ at: path });

      return info ? [{ info, path }] : [];
    });
  const columnInsertTarget = (colIndex: number, before: boolean) => {
    const entries = columnCellEntries(colIndex);

    return (
      entries.find(({ info }) =>
        before
          ? info.col === colIndex
          : info.col + info.colSpan - 1 === colIndex
      )?.path ?? null
    );
  };
  const columnDeleteTarget = (colIndex: number) => {
    const entries = columnCellEntries(colIndex);

    return entries.length > 0 && entries.every(({ info }) => info.colSpan === 1)
      ? entries[0].path
      : null;
  };
  const columnAnchor = (colIndex: number) => {
    const entries = columnCellEntries(colIndex);
    const entry =
      entries.find(({ info }) => info.col === colIndex && info.colSpan === 1) ??
      entries.find(({ info }) => info.col === colIndex) ??
      entries[0];
    const key = entry ? editor.read.key(entry.path) : null;

    return entry && key ? { colOffset: colIndex - entry.info.col, key } : null;
  };
  const resolveColumnIndex = (
    anchor: { colOffset: number; key: NodeKey } | null,
    fallbackCol: number
  ) => {
    if (!anchor) return fallbackCol;
    const cellEntry = editor.read.nodes.get(anchor.key);

    if (!cellEntry) return null;
    const ownerTable = editor.read.nodes.above({
      at: cellEntry[0],
      type: TablePlugin,
    });

    if (!ownerTable || editor.read.key(ownerTable[1]) !== tableNodeKey) {
      return null;
    }
    const info = editor.plugin(TablePlugin).read.cell({ at: cellEntry[0] });

    if (!info || anchor.colOffset >= info.colSpan) return null;

    return info.col + anchor.colOffset;
  };

  const hide = () => {
    placedRef.current = null;
    placeBox(columnResizeRef.current, null);
    placeBox(rowResizeRef.current, null);
    if (!columnMenu) placeBox(columnHandleRef.current, null);
    paintIndicator(hoverIndicatorRef, null);
  };
  const show = (target: TableEdgeTarget) => {
    const table = tableRef.current;
    const wrapper = wrapperRef.current;
    const info =
      table && wrapper && target.cell.isConnected
        ? cellInfo(target.cell)
        : null;

    if (!table || !wrapper || !info) {
      hide();
      return null;
    }
    const rtl = isRtlTable(table);
    const origin = wrapper.getBoundingClientRect();
    const rect = target.cell.getBoundingClientRect();
    const tableRect = table.getBoundingClientRect();
    const previousCol = target.colAtStart && info.col > 0;
    const previousRow = target.rowAtStart && info.row > 0;
    const startX = rtl ? rect.right : rect.left;
    const endX = rtl ? rect.left : rect.right;
    const gripCol = target.gripCol ?? info.col;
    const gripMiddle = columnOffset(gripCol) + (columnWidths[gripCol] ?? 0) / 2;
    const placed = {
      colIndex: previousCol ? info.col - 1 : info.col + info.colSpan - 1,
      columnX: (previousCol ? startX : endX) - origin.left,
      gripCol,
      rowIndex: previousRow ? info.row - 1 : info.row + info.rowSpan - 1,
    };

    placedRef.current = placed;
    placeBox(columnResizeRef.current, {
      height: rect.height + TABLE_RESIZE_EDGE,
      left: placed.columnX,
      top: rect.top - origin.top - TABLE_RESIZE_EDGE / 2,
    });
    placeBox(rowResizeRef.current, {
      left: rect.left - origin.left,
      top: (previousRow ? rect.top : rect.bottom) - origin.top,
      width: rect.width,
    });
    placeBox(
      columnHandleRef.current,
      resizingRef.current
        ? null
        : {
            left:
              (rtl
                ? tableRect.right - gripMiddle
                : tableRect.left + gripMiddle) - origin.left,
          }
    );

    return placed;
  };
  const selectedTarget = (): TableEdgeTarget | null => {
    const node = selectedCellKey
      ? editor.read.nodes.get(selectedCellKey)?.[0]
      : null;
    const dom = node ? editor.api.dom.resolveDOMNode(node) : null;
    const cell = dom ? ownedCell(dom) : null;

    return cell && cell === dom
      ? { cell, colAtStart: false, gripCol: null, rowAtStart: false }
      : null;
  };
  const refresh = () => {
    if (columnDragRef.current) return;
    if (!columnsResizable) paintIndicator(hoverIndicatorRef, null);
    if (heldRef.current && !resizingRef.current) {
      hide();
      return;
    }
    const target = activeRef.current ?? selectedTarget();

    if (target) show(target);
    else hide();
  };
  const isLatched = () =>
    resizingRef.current ||
    !!columnDragRef.current ||
    focusWithinRef.current ||
    columnMenu !== null;
  const edgeTarget = (
    cell: HTMLTableCellElement,
    { clientX, clientY }: { clientX: number; clientY: number }
  ): TableEdgeTarget => {
    const rect = cell.getBoundingClientRect();
    const table = tableRef.current;
    const startX = table && isRtlTable(table) ? rect.right : rect.left;

    return {
      cell,
      colAtStart: Math.abs(clientX - startX) <= TABLE_RESIZE_EDGE,
      gripCol: columnAt(clientX),
      rowAtStart: Math.abs(clientY - rect.top) <= TABLE_RESIZE_EDGE,
    };
  };
  const armHeldRelease = () => {
    if (clearHeldRef.current) return;
    const ownerWindow = wrapperRef.current?.ownerDocument.defaultView;

    if (!ownerWindow) return;
    const release = () => {
      clearHeldRef.current?.();
      clearHeldRef.current = null;
      heldRef.current = false;
      refresh();
    };

    ownerWindow.addEventListener('pointerup', release, { once: true });
    ownerWindow.addEventListener('pointercancel', release, { once: true });
    clearHeldRef.current = () => {
      ownerWindow.removeEventListener('pointerup', release);
      ownerWindow.removeEventListener('pointercancel', release);
    };
  };
  const touchEdgeHit = (
    target: Element | null,
    clientX: number,
    clientY: number
  ) => {
    if (!isOwnTarget(target) || overlayRef.current?.contains(target)) {
      return null;
    }
    const cell = ownedCell(target);

    if (!cell) return null;
    const info = cellInfo(cell);
    const rect = cell.getBoundingClientRect();
    const table = tableRef.current;
    const rtl = Boolean(table && isRtlTable(table));
    const startX = rtl ? rect.right : rect.left;
    const endX = rtl ? rect.left : rect.right;
    const touchEdge = TABLE_RESIZE_EDGE / 2;
    const colAtStart = Math.abs(clientX - startX) <= touchEdge;
    const rowAtStart = Math.abs(clientY - rect.top) <= touchEdge;
    const nearColumn =
      columnsResizable &&
      ((colAtStart && (info?.col ?? 0) > 0) ||
        Math.abs(clientX - endX) <= touchEdge);
    const nearRow =
      rowsResizable &&
      ((rowAtStart && (info?.row ?? 0) > 0) ||
        Math.abs(clientY - rect.bottom) <= touchEdge);

    return nearColumn || nearRow
      ? {
          edge: {
            cell,
            colAtStart,
            gripCol: columnAt(clientX),
            rowAtStart,
          },
          nearColumn,
          nearRow,
        }
      : null;
  };
  const onTouchStart = React.useEffectEvent((event: TouchEvent) => {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];

    if (
      touchEdgeHit(event.target as Element | null, touch.clientX, touch.clientY)
    ) {
      event.preventDefault();
    }
  });

  React.useEffect(() => {
    const wrapper = wrapperRef.current;

    if (!wrapper) return undefined;
    const handleTouchStart = (event: TouchEvent) => onTouchStart(event);

    wrapper.addEventListener('touchstart', handleTouchStart, {
      passive: false,
    });

    return () => {
      wrapper.removeEventListener('touchstart', handleTouchStart);
    };
  }, [wrapperRef]);
  const track = (event: React.PointerEvent<HTMLDivElement>) => {
    if (
      resizingRef.current ||
      columnDragRef.current ||
      focusWithinRef.current ||
      columnMenu !== null
    ) {
      return;
    }
    const target = event.target as Element;

    if (!isOwnTarget(target)) {
      pointerInsideRef.current = false;
      paintIndicator(hoverIndicatorRef, null);
      if (!isLatched()) {
        activeRef.current = null;
        refresh();
      }
      return;
    }
    pointerInsideRef.current = true;
    // A held button is a selection drag: borders stay inert until release.
    if (event.buttons !== 0) {
      heldRef.current = true;
      activeRef.current = null;
      hide();
      armHeldRelease();
      return;
    }
    heldRef.current = false;

    if (overlayRef.current?.contains(target)) {
      paintIndicator(
        hoverIndicatorRef,
        target === columnResizeRef.current && placedRef.current
          ? placedRef.current.columnX
          : null
      );
      return;
    }
    const cell = ownedCell(target);

    if (!cell) {
      paintIndicator(hoverIndicatorRef, null);
      if (isLatched()) return;
      activeRef.current = null;
      refresh();
      return;
    }
    activeRef.current = edgeTarget(cell, event);
    const placed = show(activeRef.current);
    const origin = wrapperRef.current?.getBoundingClientRect();
    const onColumnEdge =
      columnsResizable &&
      placed &&
      origin &&
      Math.abs(event.clientX - origin.left - placed.columnX) <=
        TABLE_RESIZE_EDGE / 2;

    paintIndicator(
      hoverIndicatorRef,
      onColumnEdge && placed ? placed.columnX : null
    );
  };
  const beginResize = useTableResize({
    containerRef: wrapperRef,
    element,
    tableRef,
    onResize,
    onResizeEnd: () => {
      resizingRef.current = false;
      onResizeEnd();
      refresh();
    },
  });
  const startResize = (
    event: React.PointerEvent<HTMLElement>,
    handle: TableResizeHandle
  ) => {
    if (!beginResize(event, handle)) return;
    resizingRef.current = true;
    heldRef.current = false;
    placeBox(columnHandleRef.current, null);
    paintIndicator(hoverIndicatorRef, null);
    onResizeStart(handle);
  };
  const stepResize = (target: TableResizeTarget, delta: number) => {
    const table = editor.read.nodes.get(tableNodeKey, {
      type: TablePlugin,
    })?.[0];

    if (!table) return;
    const resize = editor.plugin(TablePlugin).api.createResize(table, target);

    editor.plugin(TablePlugin).update.resize({
      at: tableNodeKey,
      ...resize(delta),
    });
  };
  const openColumnMenu = () => {
    const table = tableRef.current;
    const colIndex = placedRef.current?.gripCol;

    if (!table || colIndex === undefined) return;
    const locked = isColumnLocked(colIndex);
    const canMove = (to: 'next' | 'previous') =>
      !locked &&
      !authoredPreview &&
      editor
        .plugin(TablePlugin)
        .read.canMoveColumn({ at: element, from: colIndex, to });
    const canMutateColumn = !locked && !gridLocked && !authoredPreview;

    setColumnMenu({
      anchor: columnAnchor(colIndex),
      canDelete: canMutateColumn && columnDeleteTarget(colIndex) !== null,
      canInsertAfter:
        canMutateColumn && columnInsertTarget(colIndex, false) !== null,
      canInsertBefore:
        canMutateColumn && columnInsertTarget(colIndex, true) !== null,
      colIndex,
      next: canMove('next'),
      previous: canMove('previous'),
      rtl: isRtlTable(table),
    });
  };
  const dragColumn = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = columnDragRef.current;

    if (drag?.pointerId !== event.pointerId) return;
    const from = resolveColumnIndex(drag.fromAnchor, drag.from);

    if (from === null) {
      columnDragRef.current = null;
      paintIndicator(dragIndicatorRef, null);
      refresh();
      return;
    }
    const fromChanged = from !== drag.from;

    drag.from = from;
    if (!drag.dragging) {
      if (Math.abs(event.clientX - drag.startX) < 4) return;
      drag.dragging = true;
      drag.locked = isColumnLocked(from);
      placeBox(columnResizeRef.current, null);
      placeBox(rowResizeRef.current, null);
      paintIndicator(hoverIndicatorRef, null);
    } else if (fromChanged) {
      drag.locked = isColumnLocked(from);
    }
    const to = columnAt(event.clientX);

    if (to === null || (!fromChanged && to === drag.to)) return;
    drag.to = to;
    drag.admitted =
      !drag.locked &&
      to !== from &&
      editor.plugin(TablePlugin).read.canMoveColumn({ at: element, from, to });
    paintLogicalIndicator(
      dragIndicatorRef,
      tableRef.current,
      drag.admitted ? columnOffset(to > from ? to + 1 : to) : null
    );
  };
  const endColumnDrag = (
    event: React.PointerEvent<HTMLButtonElement>,
    commit: boolean
  ) => {
    const drag = columnDragRef.current;

    if (drag?.pointerId !== event.pointerId) return;
    columnDragRef.current = null;
    if (!drag.dragging) return;
    if (commit) {
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
    paintIndicator(dragIndicatorRef, null);
    if (commit && drag.admitted) {
      const from = resolveColumnIndex(drag.fromAnchor, drag.from);
      const to = columnAt(event.clientX) ?? drag.to;

      if (
        from !== null &&
        from !== to &&
        !isColumnLocked(from) &&
        editor.plugin(TablePlugin).read.canMoveColumn({ at: element, from, to })
      ) {
        editor.plugin(TablePlugin).update.moveColumn({ at: element, from, to });
      }
    }
    if (
      event.currentTarget.ownerDocument.activeElement === event.currentTarget
    ) {
      event.currentTarget.blur();
    }
    refresh();
  };

  const onLayoutChange = React.useEffectEvent(refresh);

  React.useLayoutEffect(() => {
    onLayoutChange();
  }, [
    columnMenu,
    columnWidths,
    columnsResizable,
    element,
    rowSizeOverrides,
    rowsResizable,
    selectedCellKey,
  ]);

  const menuLeft = columnMenu?.rtl ? 'next' : 'previous';
  const menuRight = columnMenu?.rtl ? 'previous' : 'next';

  return (
    <div
      ref={wrapperRef}
      className="group/table relative w-fit [&:active:not(:has([data-table-resize-handle]:active))_[data-table-resize-handle]]:cursor-text"
      data-table-wrapper="true"
      onPointerDownCapture={(event) => {
        const target = event.target as Element;

        if (!isOwnTarget(target)) return;
        if (overlayRef.current?.contains(target)) return;
        const touchHit =
          event.pointerType === 'mouse'
            ? null
            : touchEdgeHit(target, event.clientX, event.clientY);

        if (touchHit) {
          activeRef.current = touchHit.edge;
          const placed = show(touchHit.edge);

          if (placed && touchHit.nearColumn) {
            startResize(event, { colIndex: placed.colIndex });
            return;
          }
          if (placed && touchHit.nearRow) {
            startResize(event, { rowIndex: placed.rowIndex });
            return;
          }
        }
        heldRef.current = true;
        activeRef.current = null;
        hide();
        armHeldRelease();
      }}
      onPointerLeave={() => {
        pointerInsideRef.current = false;
        if (resizingRef.current || columnDragRef.current) return;
        paintIndicator(hoverIndicatorRef, null);
        if (isLatched()) return;
        activeRef.current = null;
        refresh();
      }}
      onPointerMove={track}
      onPointerUp={(event) => {
        if (!heldRef.current) return;
        heldRef.current = false;
        track(event);
      }}
    >
      {children}
      <div
        ref={overlayRef}
        className="pointer-events-none absolute inset-0 z-40 select-none"
        contentEditable={false}
        data-editor-root-chrome-ignore="true"
        suppressContentEditableWarning={true}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            focusWithinRef.current = false;
            if (!pointerInsideRef.current) activeRef.current = null;
            refresh();
          }
        }}
        onFocus={() => {
          focusWithinRef.current = true;
        }}
      >
        {columnsResizable && (
          <div
            ref={columnResizeRef}
            aria-label="Resize column"
            aria-orientation="vertical"
            className="pointer-events-auto absolute hidden w-2 -translate-x-1/2 cursor-col-resize touch-none outline-none focus-visible:bg-ring/50"
            data-table-resize-handle="column-end"
            role="separator"
            tabIndex={0}
            onKeyDown={(event) => {
              const table = tableRef.current;
              const colIndex = placedRef.current?.colIndex;

              if (
                (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
                !table ||
                colIndex === undefined
              ) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              const widen = (event.key === 'ArrowRight') !== isRtlTable(table);

              stepResize(
                { colIndex },
                widen ? TABLE_RESIZE_STEP : -TABLE_RESIZE_STEP
              );
            }}
            onPointerDown={(event) => {
              const colIndex = placedRef.current?.colIndex;

              if (colIndex !== undefined) startResize(event, { colIndex });
            }}
          />
        )}
        {rowsResizable && (
          <div
            ref={rowResizeRef}
            aria-label="Resize row"
            aria-orientation="horizontal"
            className="pointer-events-auto absolute hidden h-2 -translate-y-1/2 cursor-row-resize touch-none outline-none focus-visible:bg-ring/50"
            data-table-resize-handle="row-end"
            role="separator"
            tabIndex={0}
            onKeyDown={(event) => {
              const table = tableRef.current;
              const rowIndex = placedRef.current?.rowIndex;

              if (
                (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
                !table ||
                rowIndex === undefined
              ) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              const height =
                contentRows(table)[rowIndex]?.getBoundingClientRect().height;

              if (!height) return;
              stepResize(
                { height, rowIndex },
                event.key === 'ArrowDown'
                  ? TABLE_RESIZE_STEP
                  : -TABLE_RESIZE_STEP
              );
            }}
            onPointerDown={(event) => {
              const rowIndex = placedRef.current?.rowIndex;

              if (rowIndex !== undefined) startResize(event, { rowIndex });
            }}
          />
        )}
        <div
          ref={columnHandleRef}
          className="pointer-events-auto absolute top-0 hidden h-4 w-6 -translate-x-1/2 -translate-y-1/2"
        >
          <Button
            aria-expanded={columnMenu !== null}
            aria-haspopup="menu"
            aria-label="Drag column or open column actions"
            data-table-column-handle="true"
            variant="outline"
            className={cn(
              'absolute inset-0 h-4 w-6 p-0 has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0',
              'cursor-grab touch-none active:cursor-grabbing',
              'opacity-0 transition-opacity duration-100 group-hover/table:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100'
            )}
            onClick={(event) => {
              if (event.detail > 0 && suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              suppressClickRef.current = false;
              openColumnMenu();
            }}
            onLostPointerCapture={(event) => endColumnDrag(event, false)}
            onPointerDown={(event) => {
              const from = placedRef.current?.gripCol;

              suppressClickRef.current = false;
              if (
                event.button !== 0 ||
                !event.isPrimary ||
                from === undefined
              ) {
                return;
              }
              event.currentTarget.setPointerCapture(event.pointerId);
              columnDragRef.current = {
                admitted: false,
                dragging: false,
                from,
                fromAnchor: columnAnchor(from),
                locked: false,
                pointerId: event.pointerId,
                startX: event.clientX,
                to: from,
              };
            }}
            onPointerMove={dragColumn}
            onPointerUp={(event) => endColumnDrag(event, true)}
          >
            <GripHorizontal className="text-muted-foreground" />
          </Button>
          <DropdownMenu
            modal={false}
            open={columnMenu !== null}
            onOpenChange={(open) => {
              if (!open) setColumnMenu(null);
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
              side="bottom"
              onFinalFocus={(event) => {
                event.preventDefault();
                editor.api.dom.focus();
              }}
            >
              <DropdownMenuItem
                finalFocus={() => editor.api.dom.focus()}
                onSelect={() => {
                  if (!columnMenu) return;
                  const colIndex = resolveColumnIndex(
                    columnMenu.anchor,
                    columnMenu.colIndex
                  );

                  if (colIndex === null) return;
                  const table = editor.plugin(TablePlugin).update;

                  table.select({ at: element, colIndex });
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
                  const colIndex = resolveColumnIndex(
                    columnMenu.anchor,
                    columnMenu.colIndex
                  );

                  if (colIndex === null) return;
                  const table = editor.plugin(TablePlugin).update;
                  const at = columnInsertTarget(colIndex, true);

                  if (at) table.insertColumn({ at, before: true });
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
                  const colIndex = resolveColumnIndex(
                    columnMenu.anchor,
                    columnMenu.colIndex
                  );

                  if (colIndex === null) return;
                  const table = editor.plugin(TablePlugin).update;
                  const at = columnInsertTarget(colIndex, false);

                  if (at) table.insertColumn({ at });
                }}
              >
                <BetweenVerticalEndIcon />
                Insert column after
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!columnMenu?.[menuLeft]}
                finalFocus={() => editor.api.dom.focus()}
                onSelect={() => {
                  if (!columnMenu) return;
                  const colIndex = resolveColumnIndex(
                    columnMenu.anchor,
                    columnMenu.colIndex
                  );

                  if (colIndex === null) return;
                  const table = editor.plugin(TablePlugin).update;

                  table.moveColumn({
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
                  const colIndex = resolveColumnIndex(
                    columnMenu.anchor,
                    columnMenu.colIndex
                  );

                  if (colIndex === null) return;
                  const table = editor.plugin(TablePlugin).update;

                  table.moveColumn({
                    at: element,
                    from: colIndex,
                    to: menuRight,
                  });
                }}
              >
                <ArrowRight />
                Move column right
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!columnMenu?.canDelete}
                finalFocus={() => editor.api.dom.focus()}
                onSelect={() => {
                  if (!columnMenu) return;
                  const colIndex = resolveColumnIndex(
                    columnMenu.anchor,
                    columnMenu.colIndex
                  );

                  if (colIndex === null) return;
                  const table = editor.plugin(TablePlugin).update;
                  const at = columnDeleteTarget(colIndex);

                  if (at) table.removeColumn({ at });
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

function TableFloatingToolbar({
  children,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent>) {
  const selectedCellCount = useEditorSelector(
    (editor) => editor.plugin(TablePlugin).read.selection()?.cells.length ?? 0
  );
  const selected = useElementSelected();
  const isFocusedLast = useFocusedLast();
  const isSingleCellToolbarOpen =
    isFocusedLast && selected && selectedCellCount === 1;
  const isExpandedSelectionPending = isFocusedLast && selectedCellCount > 1;
  const isToolbarOpen = isSingleCellToolbarOpen || isExpandedSelectionPending;

  return (
    <FloatingPopover open={isToolbarOpen} modal={false}>
      <FloatingPopoverAnchor element={children as React.ReactElement} />
      {isSingleCellToolbarOpen && (
        <TableFloatingToolbarContent {...props} singleCell />
      )}
      {isExpandedSelectionPending && (
        <DelayedExpandedSelectionTableFloatingToolbarContent {...props} />
      )}
    </FloatingPopover>
  );
}

function DelayedExpandedSelectionTableFloatingToolbarContent(
  props: React.ComponentProps<typeof FloatingPopoverContent>
) {
  const [isReady, setIsReady] = React.useState(false);

  React.useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setIsReady(true);
    }, TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, []);

  if (!isReady) return null;

  return <TableFloatingToolbarContent {...props} />;
}

function TableFloatingToolbarContent({
  singleCell = false,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  singleCell?: boolean;
}) {
  const editor = useEditor();
  const element = useElement(TablePlugin);
  const canMergeSelection = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.canMerge()
  );
  const canSplitSelection = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.canSplit()
  );
  const canMerge = !singleCell && canMergeSelection;
  const canSplit = canSplitSelection;
  const [tableRtl] = React.useState(() => {
    const table = editor.api.dom.resolveDOMNode(element);

    return !!table && getComputedStyle(table).direction === 'rtl';
  });

  if (!singleCell && !canMerge && !canSplit) return null;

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
        className="no-scrollbar flex w-auto max-w-[80vw] flex-row overflow-x-auto rounded-md border bg-popover p-1 shadow-md print:hidden"
        contentEditable={false}
      >
        <ToolbarGroup>
          <ColorDropdownMenu tooltip="Background color">
            <PaintBucketIcon />
          </ColorDropdownMenu>
          {canMerge && (
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.merge();
              }}
              tooltip="Merge cells"
            >
              <CombineIcon />
            </ToolbarButton>
          )}
          {canSplit && (
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.split();
              }}
              tooltip="Split cell"
            >
              <SquareSplitHorizontalIcon />
            </ToolbarButton>
          )}

          <DropdownMenu modal={false}>
            <DropdownMenuTrigger>
              <ToolbarButton tooltip="Cell borders">
                <Grid2X2Icon />
              </ToolbarButton>
            </DropdownMenuTrigger>

            <DropdownMenuPortal>
              <TableBordersDropdownMenuContent rtl={tableRtl} />
            </DropdownMenuPortal>
          </DropdownMenu>

          {singleCell && (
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

        {singleCell && (
          <ToolbarGroup>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.insertRow({ before: true });
              }}
              tooltip="Insert row before"
            >
              <ArrowUp />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.insertRow();
              }}
              tooltip="Insert row after"
            >
              <ArrowDown />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.removeRow();
              }}
              tooltip="Delete row"
            >
              <XIcon />
            </ToolbarButton>
          </ToolbarGroup>
        )}

        {singleCell && (
          <ToolbarGroup>
            <ToolbarButton
              onClick={() => {
                editor
                  .plugin(TablePlugin)
                  .update.insertColumn({ before: true });
              }}
              tooltip="Insert column before"
            >
              {tableRtl ? <ArrowRight /> : <ArrowLeft />}
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.insertColumn();
              }}
              tooltip="Insert column after"
            >
              {tableRtl ? <ArrowLeft /> : <ArrowRight />}
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.removeColumn();
              }}
              tooltip="Delete column"
            >
              <XIcon />
            </ToolbarButton>
          </ToolbarGroup>
        )}
      </Toolbar>
    </FloatingPopoverContent>
  );
}

function TableBordersDropdownMenuContent({
  rtl,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent> & { rtl: boolean }) {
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
          onCheckedChange={() => {
            editor.plugin(TablePlugin).update.toggleBorders({ border: 'top' });
          }}
        >
          <BorderIcon side="top" />
          <div>Top Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates[right] === true}
          onCheckedChange={() => {
            editor.plugin(TablePlugin).update.toggleBorders({ border: right });
          }}
        >
          <BorderIcon side="right" />
          <div>Right Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates.bottom === true}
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
          onCheckedChange={() => {
            editor.plugin(TablePlugin).update.toggleBorders({ border: 'none' });
          }}
        >
          <BorderIcon side="none" />
          <div>No Border</div>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={borderStates.outer === true}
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

      <DropdownMenuContent align="start">
        <ToolbarMenuGroup label="Colors">
          <ColorDropdownMenuItems
            className="px-2"
            colors={DEFAULT_COLORS}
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

export function TableRowElement({
  children,
  ...props
}: EditorElementProps<typeof TableRowPlugin>) {
  const readOnly = useEditorReadOnly();
  const rowIndex = usePath((path) => path.at(-1));

  if (rowIndex === undefined) {
    throw new Error('Table row path must include an index.');
  }
  const rowSize = useElementSelector(TableRowPlugin, (node) => node.height);
  const { hasMultiRowSelection, rowSizeOverrides } = useTableResizeContext();
  const rowMinHeight = rowSizeOverrides.get(rowIndex) ?? rowSize;
  const pageBreakHeight = useTableRowPageBreak(props.element);
  const hasControls = !readOnly;

  return (
    <>
      {pageBreakHeight > 0 && (
        <tr
          aria-hidden="true"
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
        className={cn(
          'group/row data-[table-resizing=true]:[&>td>.editor-row-drag-handle]:opacity-0',
          // Opacity on the row would trap the handle's z-index below the table's
          // block gutter, and Chrome cancels a drag whose origin gets covered.
          hasControls
            ? 'data-editor-dragging:[&>:not(:first-child)]:opacity-50'
            : 'data-editor-dragging:opacity-50'
        )}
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
            className="relative z-51 w-4 max-w-4 min-w-4 p-0 select-none hover:[&>.editor-row-drag-handle]:opacity-100"
            contentEditable={false}
          >
            {!hasMultiRowSelection && <RowDragHandle />}
          </td>
        )}
        {children}
      </EditorElement>
    </>
  );
}

function RowDragHandle() {
  const editor = useEditor();
  const element = useElement(TableRowPlugin);
  const selected = useElementSelected();
  const [open, setOpen] = React.useState(false);
  const [rtl, setRtl] = React.useState(false);
  const [admitted, setAdmitted] = React.useState({
    next: false,
    previous: false,
  });
  // A lock on the row, around it or inside one of its cells keeps it in place.
  const admits = (to: 'next' | 'previous') => {
    const key = editor.key(element);
    const lock = editor.plugin(BaseLockPlugin);

    return (
      !(lock.installed && lock.read.containsLocked(key)) &&
      editor.read.transfer.check({ nodes: [key], to }).admitted
    );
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
      <Button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Drag row or open row actions"
        draggable
        variant="outline"
        className={cn(
          // Any overflow past the control column would cover the first cell's
          // block handle and keep this column hovered.
          '-translate-y-1/2 absolute top-1/2 start-0 h-6 w-4 overflow-hidden p-0 has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0',
          'cursor-grab active:cursor-grabbing',
          'editor-row-drag-handle opacity-0 transition-opacity duration-100',
          selected && '[@media(hover:none)]:opacity-100'
        )}
        onClick={(event) => {
          setRtl(getComputedStyle(event.currentTarget).direction === 'rtl');
          setAdmitted({ next: admits('next'), previous: admits('previous') });
          setOpen(true);
        }}
        onDragStart={(event) => startBlockDrag(editor, event, element)}
      >
        <GripVertical className="text-muted-foreground" />
      </Button>
      <HandleActionsMenu
        actions={[
          {
            icon: <Rows3Icon />,
            label: 'Select row',
            run: () => {
              editor
                .plugin(TablePlugin)
                .update.select({ at: element, scope: 'row' });
            },
          },
          {
            disabled: !admitted.previous,
            icon: <ArrowUp />,
            label: 'Move up',
            run: () => move('previous', 'Moved up'),
          },
          {
            disabled: !admitted.next,
            icon: <ArrowDown />,
            label: 'Move down',
            run: () => move('next', 'Moved down'),
          },
        ]}
        className="start-0 top-1/2 h-6 w-4 -translate-y-1/2"
        open={open}
        rtl={rtl}
        onOpenChange={setOpen}
      />
    </>
  );
}

export function TableCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const editor = useEditor();
  const { element } = props;
  const isHeader = element.header === true;

  const cellInfo = useElementSelector(
    TablePlugin,
    () => editor.plugin(TablePlugin).read.cell({ at: element }),
    {
      equalityFn: (next, previous) =>
        next?.col === previous?.col &&
        next?.row === previous?.row &&
        next?.colSpan === previous?.colSpan &&
        next?.rowSpan === previous?.rowSpan &&
        next?.borders === previous?.borders,
    }
  );
  const borders = cellInfo?.borders;
  const colSpan = cellInfo?.colSpan ?? element.colSpan ?? 1;
  const rowSpan = cellInfo?.rowSpan ?? element.rowSpan ?? 1;

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cn(
        'relative h-full overflow-visible border-none bg-background p-0',
        element.backgroundColor ? 'bg-(--cellBackground)' : 'bg-background',
        isHeader && 'text-start font-normal *:m-0',
        'before:size-full',
        'data-[table-cell-selected=true]:before:z-10',
        'data-[table-cell-selected=true]:before:bg-editor-primary/5',
        "before:absolute before:box-border before:select-none before:content-['']",
        borders?.bottom.width && 'before:border-b before:border-b-border',
        borders?.right.width && 'before:border-e before:border-e-border',
        borders?.left?.width && 'before:border-s before:border-s-border',
        borders?.top?.width && 'before:border-t before:border-t-border',
        'group-data-[editor-page-break-start=true]/row:before:border-t group-data-[editor-page-break-start=true]/row:before:border-t-border'
      )}
      style={
        {
          '--cellBackground': element.backgroundColor,
        } as React.CSSProperties
      }
      attributes={{
        ...props.attributes,
        colSpan,
        rowSpan,
      }}
    >
      <div
        className="relative z-20 box-border h-full px-3 py-2"
        style={
          rowSpan === 1
            ? { minHeight: 'var(--tableRowMinHeight, 0px)' }
            : undefined
        }
      >
        {props.children}
      </div>
    </EditorElement>
  );
}

export const TableKit = [
  TablePlugin.configure({
    component: TableElement,
    initialState: { defaultTableWidth: 600 },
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
