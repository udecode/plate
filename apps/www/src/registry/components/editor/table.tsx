'use client';

import { cn } from 'cn';
import {
  AlignCenterIcon,
  AlignJustifyIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDown,
  ArrowDownToLineIcon,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpToLineIcon,
  BetweenVerticalEndIcon,
  BetweenVerticalStartIcon,
  BoldIcon,
  Columns3Icon,
  CombineIcon,
  CopyIcon,
  EraserIcon,
  Grid2X2Icon,
  GripHorizontal,
  GripVertical,
  ItalicIcon,
  PaintBucketIcon,
  PlusIcon,
  Rows3Icon,
  SquareSplitHorizontalIcon,
  TableIcon,
  Trash2Icon,
  UnderlineIcon,
  XIcon,
} from 'lucide-react';
import { ElementApi, type NodeKey, SelectionApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import { useTableRowPageBreak } from 'platejs/pagination/react';
import {
  BoldPlugin,
  type EditorElementProps,
  EditorElement,
  ItalicPlugin,
  TextAlignPlugin,
  UnderlinePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElement,
  useElementSelected,
  useElementSelector,
  useFocusedLast,
  usePath,
  usePluginStore,
  useSelectionFragmentProp,
} from 'platejs/react';
import type { TableResize } from 'platejs/table';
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

import { Button } from '@/components/ui/button';
import { startBlockDrag } from '@/registry/components/editor/dnd';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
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

import {
  ColorDropdownMenuItems,
  DEFAULT_BACKGROUND_COLORS,
} from './font-color-toolbar-button';

type TableResizeContextValue = {
  hasMultiRowSelection: boolean;
  rowSizeOverrides: Map<number, number>;
};

const TABLE_CONTROL_COLUMN_WIDTH = 16;

const TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT = 1200;

const TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS = 150;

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

const contentRows = (table: HTMLTableElement) =>
  Array.from(table.rows).filter(
    (row) =>
      row.closest('table') === table &&
      !row.hasAttribute('data-editor-root-chrome-ignore')
  );

const sumWidths = (widths: readonly number[], end: number) =>
  widths.slice(0, end).reduce((total, width) => total + width, 0);

export function TableElement(props: EditorElementProps<typeof TablePlugin>) {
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
  };
  const tableResizeContext = React.useMemo(
    () => ({ hasMultiRowSelection, rowSizeOverrides }),
    [hasMultiRowSelection, rowSizeOverrides]
  );
  const tableStyle = React.useMemo(
    () =>
      hasAllExplicitWidths
        ? {
            width: `${sumWidths(columnWidths, columnWidths.length) + controlColumnWidth}px`,
          }
        : { width: '100%' },
    [controlColumnWidth, columnWidths, hasAllExplicitWidths]
  );

  const table = (
    /* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- [P0 behavior-boundary] A new table interaction collapses the prior expanded cell selection. */
    <table
      ref={tableRef}
      className={cn(
        'me-0 table h-px table-fixed border-collapse',
        hasControls && 'ms-px',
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
      <tbody className="min-w-full">{children}</tbody>
    </table>
  );

  const content = (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-node-selection-highlight': 'self',
      }}
      className={cn('overflow-x-auto pt-5 pb-7', hasControls && '-ms-4 pe-7')}
      style={{ paddingInlineStart: marginLeft }}
    >
      <TableResizeContext value={tableResizeContext}>
        {hasControls ? (
          <TableControls
            controlColumnWidth={controlColumnWidth}
            deferColumnResize={deferColumnResize}
            element={props.element}
            hasAllExplicitWidths={hasAllExplicitWidths}
            hasStoredColumnWidths={hasStoredColumnWidths}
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
          <div
            ref={wrapperRef}
            className={cn(
              'relative',
              hasAllExplicitWidths ? 'w-fit' : 'w-full'
            )}
          >
            {table}
          </div>
        )}
      </TableResizeContext>
    </EditorElement>
  );

  if (readOnly || authoredPreview) {
    return content;
  }

  return (
    <TableFloatingToolbar tableNodeKey={tableNodeKey}>
      {content}
    </TableFloatingToolbar>
  );
}

function TableControls({
  children,
  controlColumnWidth,
  deferColumnResize,
  element,
  hasAllExplicitWidths,
  hasStoredColumnWidths,
  tableNodeKey,
  tableRef,
  wrapperRef,
  onResize,
  onResizeEnd,
  onResizeStart,
}: {
  children: React.ReactNode;
  controlColumnWidth: number;
  deferColumnResize: boolean;
  element: EditorElementProps<typeof TablePlugin>['element'];
  hasAllExplicitWidths: boolean;
  hasStoredColumnWidths: boolean;
  tableNodeKey: NodeKey;
  tableRef: React.RefObject<HTMLTableElement | null>;
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  onResize: (resize: TableResize) => void;
  onResizeEnd: () => void;
  onResizeStart: (handle: TableResizeHandle) => void;
}) {
  const editor = useEditor();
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
    colIndex: number;
    isHeader: boolean;
    next: boolean;
    previous: boolean;
    rtl: boolean;
  } | null>(null);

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
        colIndex: event.colIndex,
        isHeader: headerState === true,
        next: canMove('next'),
        previous: canMove('previous'),
        rtl: event.rtl,
      });
    },
    [editor, element, hasStoredColumnWidths, isAxisLocked]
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

  const menuLeft = columnMenu?.rtl ? 'next' : 'previous';
  const menuRight = columnMenu?.rtl ? 'previous' : 'next';
  const extendRowProps = controls.getExtendBarProps('row');
  const extendColProps = controls.getExtendBarProps('column');

  return (
    <div
      ref={wrapperRef}
      {...controls.wrapperProps}
      className={cn(
        'group/table relative [&:active:not(:has([data-table-resize-handle]:active))_[data-table-resize-handle]]:cursor-text [&:hover>[data-table-extend-bar]]:opacity-100 [&:hover>[data-table-overlay]_[data-table-column-handle]]:opacity-100',
        hasAllExplicitWidths ? 'w-fit' : 'w-full'
      )}
    >
      <div
        {...controls.dragIndicatorProps}
        className="pointer-events-none absolute inset-y-0 z-36 hidden w-[3px] [translate:-1.5px_0] bg-ring/70"
        contentEditable={false}
      />
      <div
        {...controls.hoverIndicatorProps}
        className="pointer-events-none absolute inset-y-0 z-35 hidden w-[3px] [translate:-1.5px_0] bg-ring/80"
        contentEditable={false}
      />
      {children}
      {!controls.authoredPreview && !controls.gridLocked && (
        <>
          <button
            {...extendRowProps}
            aria-label="Add row"
            className={cn(
              'absolute -bottom-6 start-4 end-0 z-30 flex h-5 items-center justify-center rounded-sm border border-transparent bg-muted/60 text-muted-foreground transition-opacity duration-100 select-none',
              'cursor-pointer touch-none hover:border-border hover:bg-accent hover:text-accent-foreground',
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
          <button
            {...extendColProps}
            aria-label="Add column"
            className={cn(
              'absolute top-0 bottom-0 -end-6 z-30 flex w-5 items-center justify-center rounded-sm border border-transparent bg-muted/60 text-muted-foreground transition-opacity duration-100 select-none',
              'cursor-pointer touch-none hover:border-border hover:bg-accent hover:text-accent-foreground',
              'opacity-0 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
              controls.extendPreview?.axis === 'column' &&
                'border-ring bg-accent opacity-100'
            )}
            contentEditable={false}
            data-editor-root-chrome-ignore="true"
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
            aria-label="Resize column"
            aria-orientation="vertical"
            className="pointer-events-auto absolute hidden w-2 -translate-x-1/2 cursor-col-resize touch-none outline-none focus-visible:bg-ring/50"
          />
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
          className="pointer-events-auto absolute top-0 hidden h-4 w-6 -translate-x-1/2 -translate-y-1/2"
        >
          <Button
            {...controls.columnHandleProps}
            aria-expanded={columnMenu !== null}
            aria-haspopup="menu"
            aria-label="Drag column or open column actions"
            data-table-column-handle="true"
            variant="outline"
            className={cn(
              'absolute inset-0 h-4 w-6 p-0 has-[>svg]:px-0 focus-visible:ring-0 focus-visible:ring-offset-0',
              'cursor-grab touch-none active:cursor-grabbing',
              'opacity-0 transition-opacity duration-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100'
            )}
          >
            <GripHorizontal className="text-muted-foreground" />
          </Button>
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

function TableFloatingToolbar({
  children,
  tableNodeKey,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  tableNodeKey: NodeKey;
}) {
  const selectedCellCount = useEditorSelector((editor) => {
    const view = editor.plugin(TablePlugin).read.selection();

    return view?.tableKey === tableNodeKey ? view.cells.length : 0;
  });
  const authoredPreview = useEditorSelector(
    (editor) => {
      const authored = editor.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );
  const selected = useElementSelected();
  const isFocusedLast = useFocusedLast();
  const isSingleCellToolbarOpen =
    !authoredPreview && isFocusedLast && selected && selectedCellCount === 1;
  const isExpandedSelectionPending =
    !authoredPreview && isFocusedLast && selectedCellCount > 1;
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
  singleCell = false,
  ...props
}: React.ComponentProps<typeof FloatingPopoverContent> & {
  singleCell?: boolean;
}) {
  const editor = useEditor();
  const element = useElement(TablePlugin);
  const tableNodeKey = editor.key(element);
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
  const canMergeSelection = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.canMerge()
  );
  const canSplitSelection = useEditorSelector((innerEditor) =>
    innerEditor.plugin(TablePlugin).read.canSplit()
  );
  const canMerge = !singleCell && canMergeSelection;
  const canSplit = canSplitSelection;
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
        className="no-scrollbar flex w-auto max-w-[80vw] flex-row overflow-x-auto rounded-md border bg-popover p-1 shadow-md print:hidden"
        contentEditable={false}
      >
        {!singleCell && <TableMultiCellFormattingGroup />}
        <ToolbarGroup>
          {!gridLocked && (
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
          {canSplit && (
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.split();
                editor.api.dom.focus();
              }}
              tooltip="Split cell"
            >
              <SquareSplitHorizontalIcon />
            </ToolbarButton>
          )}

          {!gridLocked && (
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
          )}

          {!singleCell && (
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
                editor.api.dom.focus();
              }}
              tooltip="Insert row before"
            >
              <ArrowUp />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.insertRow();
                editor.api.dom.focus();
              }}
              tooltip="Insert row after"
            >
              <ArrowDown />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.removeRow();
                editor.api.dom.focus();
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
                editor.api.dom.focus();
              }}
              tooltip="Insert column before"
            >
              {tableRtl ? <ArrowRight /> : <ArrowLeft />}
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.insertColumn();
                editor.api.dom.focus();
              }}
              tooltip="Insert column after"
            >
              {tableRtl ? <ArrowLeft /> : <ArrowRight />}
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                editor.plugin(TablePlugin).update.removeColumn();
                editor.api.dom.focus();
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

export function TableRowElement({
  children,
  ...props
}: EditorElementProps<typeof TableRowPlugin>) {
  const readOnly = useEditorReadOnly();
  const authoredPreview = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      const view = authored.installed ? authored.read.view() : null;

      return view !== null && 'preview' in view;
    },
    { dependsOn: 'authored' }
  );
  const rowIndex = usePath((path) => path.at(-1));

  if (rowIndex === undefined) {
    throw new Error('Table row path must include an index.');
  }
  const rowSize = useElementSelector(TableRowPlugin, (node) => node.height);
  const { hasMultiRowSelection, rowSizeOverrides } = useTableResizeContext();
  const rowMinHeight = rowSizeOverrides.get(rowIndex) ?? rowSize;
  const pageBreakHeight = useTableRowPageBreak(props.element);
  const hasControls = !readOnly && !authoredPreview;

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
          'group/row [&:hover>td>.editor-row-drag-handle]:opacity-100 data-[table-resizing=true]:[&>td>.editor-row-drag-handle]:opacity-0',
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
            data-table-control-col=""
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
  const [menuState, setMenuState] = React.useState({
    canClear: false,
    canColor: false,
    canDelete: false,
    canDuplicate: false,
    canHeader: false,
    canInsert: false,
    isHeader: false,
    next: false,
    previous: false,
  });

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

    setRtl(isElementRtl(target));
    setMenuState({
      canClear: !locked && !authoredPreview,
      canColor: canMutateRow,
      canDelete: canMutateRow,
      canDuplicate:
        canMutateRow && !hasCrossingRowSpan && !(suggesting && hasSpans),
      canHeader: canMutateRow && headerState !== null,
      canInsert: canMutateRow,
      isHeader: headerState === true,
      next: admits('next'),
      previous: admits('previous'),
    });
    setOpen(true);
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
          'focus-visible:opacity-100 aria-expanded:opacity-100',
          selected && '[@media(hover:none)]:opacity-100'
        )}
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
        <GripVertical className="text-muted-foreground" />
      </Button>
      <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger tabIndex={-1}>
          <span
            aria-hidden
            className="pointer-events-none absolute start-0 top-1/2 h-6 w-4 -translate-y-1/2"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="center"
          side={rtl ? 'right' : 'left'}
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
                    setOpen(false);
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
        'relative h-full overflow-visible border-none p-0',
        element.backgroundColor
          ? 'bg-(--cellBackground)'
          : isHeader
            ? 'bg-muted/50'
            : 'bg-background',
        isHeader && 'text-start font-medium *:m-0',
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
    initialState: { defaultTableWidth: null },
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
