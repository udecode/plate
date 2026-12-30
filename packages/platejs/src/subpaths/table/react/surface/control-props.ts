import type * as React from 'react';

import {
  type Editor,
  elementOf,
  isElementNode,
  type NodeKey,
  select,
} from '../../../../core';
import {
  openTableGrid,
  tableInsertColumn,
  tableInsertRow,
  tableRemoveColumn,
  tableRemoveRow,
} from '../../../../features/table';
import {
  caretPointForKey,
  getGridColumnSlots,
  getGridRowSlots,
  isRtlDomElement,
  preserveTableEditorFocus,
} from '../dom-utils';
import type {
  ResolvedTableLocation,
  TableControlsExtendPreview,
  TableControlsOptions,
  TableControlsResult,
} from '../types';
import { setDismissedTableToolbar } from '../use-toolbar';
import type { SurfaceRefs } from './context';
import {
  getContentTableRowsDom,
  getElementTransformScale,
  isTableColumnSpanFree,
  TABLE_SURFACE_EXTEND_COL_STEP,
  TABLE_SURFACE_EXTEND_ROW_STEP,
  TABLE_SURFACE_EXTEND_THRESHOLD,
  TABLE_SURFACE_RESIZE_STEP,
} from './geometry';
import type { SurfacePlacement } from './placement';
import type { SurfaceResize } from './resize';

export function extendTableAxisInEditor(
  editor: Editor,
  loc: ResolvedTableLocation,
  axis: 'column' | 'row',
  delta: number,
  isAxisLocked?: TableControlsOptions['isAxisLocked']
): boolean {
  const count = Math.abs(Math.trunc(delta));
  const { tableKey } = loc;
  let mutated = false;
  editor.update(
    (tx) => {
      for (let i = 0; i < count; i++) {
        const grid = openTableGrid(tx, tableKey);
        if (!grid) break;
        const size = axis === 'row' ? grid.rows : grid.columns;
        if (delta < 0) {
          if (size <= 1 || isAxisLocked?.(axis, size - 1)) break;
          const entries =
            axis === 'row'
              ? getGridRowSlots(tx, tableKey, size - 1)
              : getGridColumnSlots(tx, tableKey, size - 1);
          if (
            entries.some((entry) => {
              const cell = elementOf(tx, entry.key)?.node;
              return (
                entry.colSpan > 1 ||
                entry.rowSpan > 1 ||
                !cell ||
                !isElementNode(cell) ||
                Boolean((cell as { readonly locked?: unknown }).locked) ||
                cell.children.some(
                  (block) =>
                    !isElementNode(block) ||
                    block.type !== 'paragraph' ||
                    block.children.some(
                      (leaf) => isElementNode(leaf) || leaf.text !== ''
                    )
                )
              );
            })
          ) {
            break;
          }
        }
        const ok =
          axis === 'row'
            ? delta > 0
              ? tableInsertRow(tx, { at: tableKey, index: size })
              : tableRemoveRow(tx, { at: tableKey, index: size - 1 })
            : delta > 0
              ? tableInsertColumn(tx, { at: tableKey, index: size })
              : tableRemoveColumn(tx, { at: tableKey, index: size - 1 });
        if (!ok) break;
        mutated = true;
        if (delta > 0) {
          const afterGrid = openTableGrid(tx, tableKey);
          const cell = afterGrid?.cell(
            axis === 'row' ? size : 0,
            axis === 'column' ? size : 0
          );
          const pt = cell ? caretPointForKey(tx, cell.key) : null;
          if (pt) select(tx, pt);
        }
      }
    },
    { merge: false }
  );
  return mutated;
}

export function buildColumnTargetHelpers(
  editor: Editor | null,
  getTableLocation: () => ResolvedTableLocation | null,
  columnCount: number
): Readonly<{
  getColumnCellKeys: (colIndex: number) => NodeKey[];
  getColumnDeleteTarget: (colIndex: number) => NodeKey | null;
  getColumnInsertTarget: (colIndex: number, before: boolean) => NodeKey | null;
}> {
  return {
    getColumnCellKeys: (colIndex) => {
      const loc = getTableLocation();
      if (!editor || !loc) return [];
      return getGridColumnSlots(editor, loc.tableKey, colIndex).map(
        (e) => e.key
      );
    },
    getColumnDeleteTarget: (colIndex) => {
      const loc = getTableLocation();
      if (
        !editor ||
        !loc ||
        columnCount <= 1 ||
        colIndex < 0 ||
        colIndex >= columnCount ||
        !isTableColumnSpanFree(loc.element, colIndex)
      ) {
        return null;
      }
      return getGridColumnSlots(editor, loc.tableKey, colIndex)[0]?.key ?? null;
    },
    getColumnInsertTarget: (colIndex, before) => {
      const loc = getTableLocation();
      if (!editor || !loc || colIndex < 0) return null;
      const grid = openTableGrid(editor, loc.tableKey);
      if (!grid) return null;
      const targetCol = Math.min(
        grid.columns - 1,
        before ? colIndex : colIndex + 1
      );
      return grid.cell(0, targetCol)?.key ?? null;
    },
  };
}

export function buildColumnHandleProps(params: {
  readonly activeColIndex: number;
  readonly columnMenuOpen: boolean;
  readonly custom?: TableControlsOptions;
  readonly dragColumn: (event: React.PointerEvent<HTMLButtonElement>) => void;
  readonly endColumnDrag: (
    event: React.PointerEvent<HTMLButtonElement>,
    commit: boolean
  ) => void;
  readonly editor: Editor | null;
  readonly getAxisAnchor: TableControlsResult['getAxisAnchor'];
  readonly getColumnCellKeys: (colIndex: number) => NodeKey[];
  readonly getColumnDeleteTarget: (colIndex: number) => NodeKey | null;
  readonly getColumnInsertTarget: (
    colIndex: number,
    before: boolean
  ) => NodeKey | null;
  readonly getTableLocation: () => ResolvedTableLocation | null;
  readonly readOnly: boolean;
  readonly refs: SurfaceRefs;
  readonly selectedColumnIndex: number | null;
  readonly setActiveColIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly setColumnMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setMenuOpen: (open: boolean) => void;
}): TableControlsResult['columnHandleProps'] {
  const {
    activeColIndex,
    columnMenuOpen,
    custom,
    dragColumn,
    editor,
    endColumnDrag,
    getAxisAnchor,
    getColumnCellKeys,
    getColumnDeleteTarget,
    getColumnInsertTarget,
    getTableLocation,
    readOnly,
    refs,
    selectedColumnIndex,
    setActiveColIndex,
    setColumnMenuOpen,
    setMenuOpen,
  } = params;

  return {
    onClick: (event) => {
      if (event.detail > 0 && refs.get('suppressColumnClick')) {
        refs.set('suppressColumnClick', false);
        return;
      }
      refs.set('suppressColumnClick', false);
      const colIndex =
        refs.get('placed')?.gripCol ?? selectedColumnIndex ?? activeColIndex;
      setActiveColIndex(colIndex);
      const loc = getTableLocation();
      if (editor && loc) {
        const entries = getGridColumnSlots(editor, loc.tableKey, colIndex);
        const firstKey = entries[0]?.key;
        const lastKey = entries.at(-1)?.key ?? firstKey;
        if (firstKey && lastKey) {
          editor.update((tx) =>
            select(tx, {
              anchor: firstKey,
              focus: lastKey,
              kind: 'grid',
              table: loc.tableKey,
            })
          );
          preserveTableEditorFocus(editor, loc.root);
        }
      }
      if (editor) {
        setDismissedTableToolbar(editor, null);
      }
      if (custom?.onColumnHandleClick) {
        custom.onColumnHandleClick({
          anchor: getAxisAnchor('column', colIndex),
          cellKeys: getColumnCellKeys(colIndex),
          colIndex,
          deleteTarget: getColumnDeleteTarget(colIndex),
          insertAfter: getColumnInsertTarget(colIndex, false),
          insertBefore: getColumnInsertTarget(colIndex, true),
          rtl: isRtlDomElement(refs.get('table')),
          setMenuOpen,
        });
        return;
      }
      const nextOpen = !columnMenuOpen;
      setColumnMenuOpen(nextOpen);
      setMenuOpen(nextOpen);
    },
    onLostPointerCapture: (event) => endColumnDrag(event, false),
    onPointerCancel: (event) => endColumnDrag(event, false),
    onPointerDown: (event) => {
      const from = refs.get('placed')?.gripCol ?? selectedColumnIndex;
      refs.set('suppressColumnClick', false);
      if (
        event.button !== 0 ||
        !event.isPrimary ||
        from === null ||
        from === undefined ||
        readOnly
      ) {
        return;
      }
      event.currentTarget.setPointerCapture?.(event.pointerId);
      refs.set('columnDrag', {
        admitted: false,
        dragging: false,
        from,
        pointerId: event.pointerId,
        startX: event.clientX,
        to: from,
      });
    },
    onPointerMove: dragColumn,
    onPointerUp: (event) => endColumnDrag(event, true),
  };
}

export function buildResizeHandleProps(params: {
  readonly autoFitColumn: SurfaceResize['autoFitColumn'];
  readonly columnsResizable: boolean;
  readonly commitColumnWidths: SurfaceResize['commitColumnWidths'];
  readonly commitRowHeight: SurfaceResize['commitRowHeight'];
  readonly computeResizedColumnWidths: SurfaceResize['computeResizedColumnWidths'];
  readonly getRenderedWidths: SurfacePlacement['getRenderedWidths'];
  readonly refs: SurfaceRefs;
  readonly rowsResizable: boolean;
  readonly setColumnResizeNode: (node: HTMLDivElement | null) => void;
  readonly setRowResizeNode: (node: HTMLDivElement | null) => void;
  readonly startResizeSession: SurfaceResize['startResizeSession'];
}): Readonly<{
  columnResizeProps: TableControlsResult['columnResizeProps'];
  rowResizeProps: TableControlsResult['rowResizeProps'];
}> {
  const {
    autoFitColumn,
    columnsResizable,
    commitColumnWidths,
    commitRowHeight,
    computeResizedColumnWidths,
    getRenderedWidths,
    refs,
    rowsResizable,
    setColumnResizeNode,
    setRowResizeNode,
    startResizeSession,
  } = params;

  return {
    columnResizeProps: {
      'data-table-resize-handle': 'column-end',
      onDoubleClick: (event) => {
        const colIndex = refs.get('placed')?.colIndex;
        if (!columnsResizable || colIndex === undefined) return;
        // native-override: auto-fit column width on handle double-click without triggering native word selection
        event.preventDefault();
        event.stopPropagation();
        autoFitColumn(colIndex);
      },
      onKeyDown: (event) => {
        const t = refs.get('table');
        const colIndex = refs.get('placed')?.colIndex;
        if (
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          !columnsResizable ||
          (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
          !t ||
          colIndex === undefined
        ) {
          return;
        }
        // native-override: resize focused column separator with arrow keys instead of scrolling the viewport
        event.preventDefault();
        event.stopPropagation();
        const widen = (event.key === 'ArrowRight') !== isRtlDomElement(t);
        const startWidths = getRenderedWidths();
        if (colIndex < 0 || colIndex >= startWidths.length) return;
        commitColumnWidths(
          computeResizedColumnWidths(
            startWidths,
            colIndex,
            widen ? TABLE_SURFACE_RESIZE_STEP : -TABLE_SURFACE_RESIZE_STEP
          )
        );
      },
      onPointerDown: (event) => {
        const colIndex = refs.get('placed')?.colIndex;
        if (event.detail >= 2) {
          // native-override: suppress native text selection on double-click pointerdown before auto-fit runs
          event.preventDefault();
          return;
        }
        if (columnsResizable && colIndex !== undefined) {
          startResizeSession(event, { colIndex });
        }
      },
      ref: setColumnResizeNode,
      role: 'separator',
      tabIndex: 0,
    },
    rowResizeProps: {
      'data-table-resize-handle': 'row-end',
      onKeyDown: (event) => {
        const t = refs.get('table');
        const rowIndex = refs.get('placed')?.rowIndex;
        if (
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          !rowsResizable ||
          (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
          !t ||
          rowIndex === undefined
        ) {
          return;
        }
        const rawH =
          getContentTableRowsDom(t)[rowIndex]?.getBoundingClientRect().height;
        if (!rawH) return;
        const h = rawH / getElementTransformScale(t).y;
        // native-override: resize focused row separator with arrow keys instead of scrolling the viewport
        event.preventDefault();
        event.stopPropagation();
        commitRowHeight(
          rowIndex,
          h +
            (event.key === 'ArrowDown'
              ? TABLE_SURFACE_RESIZE_STEP
              : -TABLE_SURFACE_RESIZE_STEP)
        );
      },
      onPointerDown: (event) => {
        const rowIndex = refs.get('placed')?.rowIndex;
        if (rowsResizable && rowIndex !== undefined) {
          startResizeSession(event, { rowIndex });
        }
      },
      ref: setRowResizeNode,
      role: 'separator',
      tabIndex: 0,
    },
  };
}

export function buildExtendAndInsertPropFactories(params: {
  readonly activeColIndex: number;
  readonly activeRowIndex: number;
  readonly editor: Editor | null;
  readonly extendAxis: (axis: 'column' | 'row', delta?: number) => boolean;
  readonly finishExtendDrag: (
    event: React.PointerEvent<HTMLButtonElement>,
    commit: boolean
  ) => void;
  readonly getTableLocation: () => ResolvedTableLocation | null;
  readonly hideControls: () => void;
  readonly readOnly: boolean;
  readonly refs: SurfaceRefs;
  readonly setColumnInsertNode: (node: HTMLButtonElement | null) => void;
  readonly setExtendPreview: React.Dispatch<
    React.SetStateAction<TableControlsExtendPreview | null>
  >;
  readonly setRowInsertNode: (node: HTMLButtonElement | null) => void;
}): Readonly<{
  getExtendBarProps: TableControlsResult['getExtendBarProps'];
  getInsertButtonProps: TableControlsResult['getInsertButtonProps'];
}> {
  const {
    activeColIndex,
    activeRowIndex,
    editor,
    extendAxis,
    finishExtendDrag,
    getTableLocation,
    hideControls,
    readOnly,
    refs,
    setColumnInsertNode,
    setExtendPreview,
    setRowInsertNode,
  } = params;

  return {
    getExtendBarProps: (axis) => ({
      'data-table-extend-bar': axis,
      disabled: readOnly,
      onClick: (event) => {
        if (event.detail > 0 && refs.get('suppressExtendClick')) {
          refs.set('suppressExtendClick', false);
          return;
        }
        refs.set('suppressExtendClick', false);
        refs.set('activeEdge', null);
        hideControls();
        extendAxis(axis, 1);
      },
      onLostPointerCapture: (event) => finishExtendDrag(event, false),
      onPointerCancel: (event) => finishExtendDrag(event, false),
      onPointerDown: (event) => {
        if (readOnly || event.button !== 0 || !event.isPrimary) return;
        const rtl = Boolean(
          axis === 'column' && isRtlDomElement(refs.get('table'))
        );
        refs.set('suppressExtendClick', false);
        setExtendPreview(null);
        event.currentTarget.setPointerCapture?.(event.pointerId);
        refs.set('extendDrag', {
          axis,
          delta: 0,
          dragging: false,
          pointerId: event.pointerId,
          rtl,
          startPos: axis === 'row' ? event.clientY : event.clientX,
        });
      },
      onPointerMove: (event) => {
        const drag = refs.get('extendDrag');
        if (drag?.pointerId !== event.pointerId || drag.axis !== axis) return;
        const cur = axis === 'row' ? event.clientY : event.clientX;
        const scale = getElementTransformScale(refs.get('wrapper'));
        const rawDelta =
          (drag.rtl ? drag.startPos - cur : cur - drag.startPos) /
          (axis === 'row' ? scale.y : scale.x);
        if (!drag.dragging) {
          if (Math.abs(rawDelta) < TABLE_SURFACE_EXTEND_THRESHOLD) return;
          drag.dragging = true;
        }
        const step =
          axis === 'row'
            ? TABLE_SURFACE_EXTEND_ROW_STEP
            : TABLE_SURFACE_EXTEND_COL_STEP;
        const nextDelta = Math.max(0, Math.round(rawDelta / step));
        if (nextDelta !== drag.delta) {
          drag.delta = nextDelta;
          setExtendPreview({ axis, delta: nextDelta });
        }
      },
      onPointerUp: (event) => finishExtendDrag(event, true),
      type: 'button',
    }),
    getInsertButtonProps: (axis) => ({
      'data-table-insert-line': axis,
      onClick: (event) => {
        event.stopPropagation();
        if (!editor || readOnly) return;
        const loc = getTableLocation();
        if (!loc) return;
        if (axis === 'column') {
          const gap = refs.get('insertGap').column;
          const insertAt = gap
            ? gap.before
              ? gap.colIndex
              : gap.colIndex + 1
            : activeColIndex + 1;
          tableInsertColumn(editor, { at: loc.tableKey, index: insertAt });
        } else {
          const gap = refs.get('insertGap').row;
          const insertAt = gap
            ? gap.before
              ? gap.rowIndex
              : gap.rowIndex + 1
            : activeRowIndex + 1;
          tableInsertRow(editor, { at: loc.tableKey, index: insertAt });
        }
        refs.set('focusWithin', false);
        hideControls();
      },
      onMouseDown: (event) => {
        // native-override: preserve editor focus and selection when clicking table row or column insert button
        event.preventDefault();
      },
      ref: axis === 'column' ? setColumnInsertNode : setRowInsertNode,
      type: 'button',
    }),
  };
}
