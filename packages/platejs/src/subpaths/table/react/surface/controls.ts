import type * as React from 'react';
import { useCallback, useMemo } from 'react';

import { openTableGrid } from '../../../../features/table';
import { findCellSlotInGrid } from '../../../../features/table/grid';
import { getTableRowKeys } from '../dom-utils';
import type { TableControlsResult } from '../types';
import type { SurfaceRefs, TableSurfaceContext } from './context';
import {
  buildColumnHandleProps,
  buildColumnTargetHelpers,
  buildExtendAndInsertPropFactories,
  buildResizeHandleProps,
  extendTableAxisInEditor,
} from './control-props';
import {
  canMoveTableColumn,
  getTableAxisAnchor,
  moveTableColumnInEditor,
  paintLogicalTableIndicator,
  paintTableIndicatorLine,
  placeTableControlBox,
  sumColumnWidths,
} from './geometry';
import type { SurfaceMenus } from './menus';
import type { SurfacePlacement } from './placement';
import type { SurfaceResize } from './resize';

function useSurfaceNodeRefSetters(refs: SurfaceRefs) {
  const setOverlayNode = useCallback(
    (node: HTMLDivElement | null) => {
      refs.set('overlay', node);
    },
    [refs]
  );
  const setColumnResizeNode = useCallback(
    (node: HTMLDivElement | null) => {
      refs.set('columnResize', node);
    },
    [refs]
  );
  const setRowResizeNode = useCallback(
    (node: HTMLDivElement | null) => {
      refs.set('rowResize', node);
    },
    [refs]
  );
  const setColumnHandleNode = useCallback(
    (node: HTMLDivElement | null) => {
      refs.set('columnHandle', node);
    },
    [refs]
  );
  const setColumnInsertNode = useCallback(
    (node: HTMLButtonElement | null) => {
      refs.set('columnInsert', node);
    },
    [refs]
  );
  const setRowInsertNode = useCallback(
    (node: HTMLButtonElement | null) => {
      refs.set('rowInsert', node);
    },
    [refs]
  );
  const setDragIndicatorNode = useCallback(
    (node: HTMLDivElement | null) => {
      refs.set('dragIndicator', node);
    },
    [refs]
  );
  const setHoverIndicatorNode = useCallback(
    (node: HTMLDivElement | null) => {
      refs.set('hoverIndicator', node);
    },
    [refs]
  );
  const setRowHandleSlotNode = useCallback(
    (node: HTMLDivElement | null) => {
      refs.set('rowHandleSlot', node);
    },
    [refs]
  );

  return {
    setColumnHandleNode,
    setColumnInsertNode,
    setColumnResizeNode,
    setDragIndicatorNode,
    setHoverIndicatorNode,
    setOverlayNode,
    setRowHandleSlotNode,
    setRowInsertNode,
    setRowResizeNode,
  };
}

/** Binds table handle, insert, extend, and resize props for a table surface. */
export function useSurfaceControls(
  ctx: TableSurfaceContext,
  placement: SurfacePlacement,
  resize: SurfaceResize,
  menus?: SurfaceMenus
): {
  readonly controls: TableControlsResult;
  readonly setRowHandleSlotNode: (node: HTMLDivElement | null) => void;
} {
  const {
    activeColIndex,
    activeRowIndex,
    authoredPreview,
    columnCount,
    columnMenuOpen,
    columnsResizable,
    controlColumnWidth,
    custom,
    editor,
    effectiveGridLocked,
    extendPreview,
    getTableLocation,
    hasMultiRowSelection,
    readOnly,
    refs,
    refresh,
    rowCount,
    rowsResizable,
    selectedColumnIndex,
    setActiveColIndex,
    setColumnMenuOpen,
    setExtendPreview,
    setMenuOpen,
    suggesting,
    tableGridLocked,
  } = ctx;
  const { columnAtClientX, getRenderedWidths, hideControls, refreshControls } =
    placement;
  const {
    autoFitColumn,
    commitColumnWidths,
    commitRowHeight,
    computeResizedColumnWidths,
    startResizeSession,
  } = resize;

  const fallbackGetAxisAnchor = useCallback<
    TableControlsResult['getAxisAnchor']
  >(
    (axis, index) =>
      getTableAxisAnchor(editor, getTableLocation(), axis, index),
    [editor, getTableLocation]
  );

  const fallbackMoveColumnInEditor = useCallback(
    (from: number, to: number): boolean => {
      if (readOnly) return false;
      if (!moveTableColumnInEditor(editor, getTableLocation(), from, to)) {
        return false;
      }
      setActiveColIndex(to);
      return true;
    },
    [editor, getTableLocation, readOnly, setActiveColIndex]
  );

  const getAxisAnchor = menus?.getAxisAnchor ?? fallbackGetAxisAnchor;
  const moveColumnInEditor =
    menus?.moveColumnInEditor ?? fallbackMoveColumnInEditor;

  const extendAxis = useCallback(
    (axis: 'column' | 'row', delta = 1): boolean => {
      if (!editor || readOnly || delta === 0) return false;
      const loc = getTableLocation();
      if (!loc) return false;
      refs.set('activeEdge', null);
      hideControls();
      if (authoredPreview || tableGridLocked || !Number.isFinite(delta)) {
        return false;
      }
      return extendTableAxisInEditor(
        editor,
        loc,
        axis,
        delta,
        custom?.isAxisLocked
      );
    },
    [
      authoredPreview,
      custom,
      editor,
      getTableLocation,
      hideControls,
      readOnly,
      refs,
      tableGridLocked,
    ]
  );

  const {
    setColumnHandleNode,
    setColumnInsertNode,
    setColumnResizeNode,
    setDragIndicatorNode,
    setHoverIndicatorNode,
    setOverlayNode,
    setRowHandleSlotNode,
    setRowInsertNode,
    setRowResizeNode,
  } = useSurfaceNodeRefSetters(refs);

  const dragColumn = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      const drag = refs.get('columnDrag');
      if (drag?.pointerId !== event.pointerId) return;
      if (!drag.dragging) {
        if (Math.abs(event.clientX - drag.startX) < 4) return;
        drag.dragging = true;
        refs.set('insertGap', { column: null, row: null });
        placeTableControlBox(refs.get('columnResize'), null);
        placeTableControlBox(refs.get('rowResize'), null);
        placeTableControlBox(refs.get('columnInsert'), null);
        placeTableControlBox(refs.get('rowInsert'), null);
        paintTableIndicatorLine(refs.get('hoverIndicator'), null);
      }
      const to = columnAtClientX(event.clientX);
      if (to === null || to === drag.to) return;
      drag.to = to;
      const loc = getTableLocation();
      drag.admitted = Boolean(
        loc &&
        to !== drag.from &&
        canMoveTableColumn(loc.element, drag.from, to)
      );
      const widths = getRenderedWidths();
      paintLogicalTableIndicator(
        refs.get('dragIndicator'),
        refs.get('table'),
        refs.get('wrapper'),
        drag.admitted
          ? controlColumnWidth +
              sumColumnWidths(widths, to > drag.from ? to + 1 : to)
          : null
      );
    },
    [
      columnAtClientX,
      controlColumnWidth,
      getRenderedWidths,
      getTableLocation,
      refs,
    ]
  );

  const endColumnDrag = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>, commit: boolean) => {
      const drag = refs.get('columnDrag');
      if (drag?.pointerId !== event.pointerId) return;
      refs.set('columnDrag', null);
      if (!drag.dragging) return;
      if (commit) {
        refs.set('suppressColumnClick', true);
        setTimeout(() => {
          refs.set('suppressColumnClick', false);
        }, 0);
      }
      paintTableIndicatorLine(refs.get('dragIndicator'), null);
      if (commit && drag.admitted) {
        const to = columnAtClientX(event.clientX) ?? drag.to;
        if (to !== drag.from) {
          moveColumnInEditor(drag.from, to);
        }
      }
      refreshControls();
    },
    [columnAtClientX, moveColumnInEditor, refs, refreshControls]
  );

  const finishExtendDrag = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>, commit: boolean) => {
      const drag = refs.get('extendDrag');
      if (!drag) {
        setExtendPreview(null);
        return;
      }
      if (drag.pointerId !== event.pointerId) return;
      refs.set('extendDrag', null);
      setExtendPreview(null);
      if (!drag.dragging) return;
      if (commit) {
        refs.set('suppressExtendClick', true);
        setTimeout(() => {
          refs.set('suppressExtendClick', false);
        }, 0);
        if (drag.delta !== 0) {
          extendAxis(drag.axis, drag.delta);
        }
      }
    },
    [extendAxis, refs, setExtendPreview]
  );

  const controls = useMemo<TableControlsResult>(() => {
    const { getColumnCellKeys, getColumnDeleteTarget, getColumnInsertTarget } =
      buildColumnTargetHelpers(editor, getTableLocation, columnCount);

    const { columnResizeProps, rowResizeProps } = buildResizeHandleProps({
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
    });

    const { getExtendBarProps, getInsertButtonProps } =
      buildExtendAndInsertPropFactories({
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
      });

    return {
      authoredPreview,
      columnCount,
      columnHandleContainerProps: {
        ref: setColumnHandleNode,
      },
      columnHandleProps: buildColumnHandleProps({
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
      }),
      columnResizeProps,
      columnsResizable,
      dragIndicatorProps: {
        ref: setDragIndicatorNode,
      },
      extendAxis,
      extendPreview:
        readOnly || authoredPreview || tableGridLocked ? null : extendPreview,
      getAxisAnchor,
      getColumnCellKeys,
      getColumnDeleteTarget,
      getColumnInsertTarget,
      getExtendBarProps,
      getInsertButtonProps,
      getPlaced: () => refs.get('placed'),
      gridLocked: effectiveGridLocked,
      hasMultiRowSelection,
      hoverIndicatorProps: {
        ref: setHoverIndicatorNode,
      },
      overlayProps: {
        'data-foreign-surface': 'table-controls',
        onBlur: (event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            refs.set('focusWithin', false);
            if (!refs.get('pointerInside')) {
              refs.set('activeEdge', null);
            }
            refreshControls();
          }
        },
        onFocus: () => {
          refs.set('focusWithin', true);
        },
        ref: setOverlayNode,
      },
      refresh,
      resolveAxisIndex: (axis, anchor, fallback) => {
        if (anchor && editor) {
          const loc = getTableLocation();
          if (loc) {
            if (axis === 'row') {
              const rowIdx = getTableRowKeys(editor, loc.tableKey).indexOf(
                anchor.key
              );
              if (rowIdx !== -1) return rowIdx;
            } else {
              const grid = openTableGrid(editor, loc.tableKey);
              const slot = grid ? findCellSlotInGrid(grid, anchor.key) : null;
              if (slot) return slot.col;
            }
          }
        }
        return fallback;
      },
      rowCount,
      rowResizeProps,
      rowsResizable,
      setMenuOpen,
      suggesting,
      wrapperProps: {
        'data-table-wrapper': 'true',
      } as TableControlsResult['wrapperProps'],
    };
  }, [
    activeColIndex,
    activeRowIndex,
    authoredPreview,
    autoFitColumn,
    columnCount,
    columnMenuOpen,
    columnsResizable,
    commitColumnWidths,
    commitRowHeight,
    computeResizedColumnWidths,
    custom,
    dragColumn,
    editor,
    effectiveGridLocked,
    endColumnDrag,
    extendAxis,
    extendPreview,
    finishExtendDrag,
    getAxisAnchor,
    getRenderedWidths,
    getTableLocation,
    hasMultiRowSelection,
    hideControls,
    readOnly,
    refs,
    refresh,
    refreshControls,
    rowCount,
    rowsResizable,
    selectedColumnIndex,
    setActiveColIndex,
    setColumnHandleNode,
    setColumnInsertNode,
    setColumnMenuOpen,
    setColumnResizeNode,
    setDragIndicatorNode,
    setExtendPreview,
    setHoverIndicatorNode,
    setMenuOpen,
    setOverlayNode,
    setRowInsertNode,
    setRowResizeNode,
    startResizeSession,
    suggesting,
    tableGridLocked,
  ]);

  return { controls, setRowHandleSlotNode };
}
