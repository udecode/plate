import type * as React from 'react';
import { useCallback, useMemo } from 'react';

import { isElementNode, type Path } from '../../../../core';
import {
  BaseTablePlugin,
  type TableElement,
  TableMap,
} from '../../../../features/table';
import {
  buildGridSelection,
  clearNativeSelectionPreservingFocus,
} from '../dom-utils';
import type { TableControlsResult } from '../types';
import { setDismissedTableToolbar } from '../use-toolbar';
import type { TableSurfaceContext } from './context';
import {
  canMoveTableColumn,
  getColumnEntriesFromMap,
  getContentTableRowsDom,
  getElementTransformScale,
  getRowEntriesFromMap,
  isRtlDomElement,
  isTableColumnSpanFree,
  paintLogicalTableIndicator,
  paintTableIndicatorLine,
  placeTableControlBox,
  sumColumnWidths,
  TABLE_SURFACE_EXTEND_COL_STEP,
  TABLE_SURFACE_EXTEND_ROW_STEP,
  TABLE_SURFACE_EXTEND_THRESHOLD,
  TABLE_SURFACE_RESIZE_STEP,
} from './geometry';
import type { SurfaceMenus } from './menus';
import type { SurfacePlacement } from './placement';
import type { SurfaceResize } from './resize';

export function useSurfaceControls(
  ctx: TableSurfaceContext,
  placement: SurfacePlacement,
  resize: SurfaceResize,
  menus: SurfaceMenus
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
  const { getAxisAnchor, moveColumnInEditor } = menus;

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
      const count = Math.abs(Math.trunc(delta));
      const { tablePath } = loc;
      const committed = editor.tx(
        (tx) => {
          const cmds = tx.plugin(BaseTablePlugin);
          for (let i = 0; i < count; i++) {
            const table = tx.nodes.get(tablePath)?.[0];
            if (!table || !isElementNode(table)) break;
            const grid = TableMap.get(table);
            const size = axis === 'row' ? grid.height : grid.width;
            if (delta < 0) {
              if (size <= 1 || custom?.isAxisLocked?.(axis, size - 1)) break;
              const entries = (
                axis === 'row' ? getRowEntriesFromMap : getColumnEntriesFromMap
              )(table as TableElement, tablePath, size - 1);
              if (
                entries.some((entry) => {
                  const cell = tx.nodes.get(entry.path)?.[0];
                  return (
                    entry.colSpan > 1 ||
                    entry.rowSpan > 1 ||
                    !cell ||
                    !isElementNode(cell) ||
                    cell.locked ||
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
                  ? cmds.insertRow(tablePath, size)
                  : cmds.deleteRow(tablePath, size - 1)
                : delta > 0
                  ? cmds.insertColumn(tablePath, size)
                  : cmds.deleteColumn(tablePath, size - 1);
            if (!ok) break;
            if (delta > 0) {
              const point = tx.points.start([
                ...tablePath,
                axis === 'row' ? size : 0,
                axis === 'column' ? size : 0,
              ]);
              if (point) tx.selection.set(point);
            }
          }
        },
        { merge: false }
      );
      return committed !== null;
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
    const getColumnCellPaths = (colIndex: number): Path[] => {
      const loc = getTableLocation();
      if (!loc) return [];
      return getColumnEntriesFromMap(loc.element, loc.tablePath, colIndex).map(
        (e) => e.path
      );
    };

    const getColumnDeleteTarget = (colIndex: number): Path | null => {
      const loc = getTableLocation();
      if (
        !loc ||
        columnCount <= 1 ||
        colIndex < 0 ||
        colIndex >= columnCount ||
        !isTableColumnSpanFree(loc.element, colIndex)
      ) {
        return null;
      }
      return (
        getColumnEntriesFromMap(loc.element, loc.tablePath, colIndex)[0]
          ?.path ?? null
      );
    };

    const getColumnInsertTarget = (
      colIndex: number,
      before: boolean
    ): Path | null => {
      const loc = getTableLocation();
      if (!loc || colIndex < 0) return null;
      return [...loc.tablePath, 0, before ? colIndex : colIndex + 1];
    };

    return {
      authoredPreview,
      columnCount,
      columnHandleContainerProps: {
        ref: setColumnHandleNode,
      },
      columnHandleProps: {
        onClick: (event) => {
          if (event.detail > 0 && refs.get('suppressColumnClick')) {
            refs.set('suppressColumnClick', false);
            return;
          }
          refs.set('suppressColumnClick', false);
          const colIndex =
            refs.get('placed')?.gripCol ??
            selectedColumnIndex ??
            activeColIndex;
          setActiveColIndex(colIndex);
          const loc = getTableLocation();
          if (editor && loc) {
            const entries = getColumnEntriesFromMap(
              loc.element,
              loc.tablePath,
              colIndex
            );
            const paths = entries.map((e) => e.path);
            if (paths.length > 0) {
              const lastPath = paths.at(-1) ?? paths[0];
              editor.tx((tx) => {
                tx.setSelection(
                  buildGridSelection(loc.tablePath, paths, paths[0], lastPath)
                );
              });
              clearNativeSelectionPreservingFocus(
                editor.api?.dom?.editable?.() ?? null
              );
            }
          }
          if (editor) {
            setDismissedTableToolbar(editor, null);
          }
          if (custom?.onColumnHandleClick) {
            custom.onColumnHandleClick({
              anchor: getAxisAnchor('column', colIndex),
              cellPaths: getColumnCellPaths(colIndex),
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
      },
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
      columnsResizable,
      dragIndicatorProps: {
        ref: setDragIndicatorNode,
      },
      extendAxis,
      extendPreview:
        readOnly || authoredPreview || tableGridLocked ? null : extendPreview,
      getAxisAnchor,
      getColumnCellPaths,
      getColumnDeleteTarget,
      getColumnInsertTarget,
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
          const cmds = editor.use(BaseTablePlugin).do;
          if (axis === 'column') {
            const gap = refs.get('insertGap').column;
            const insertAt = gap
              ? gap.before
                ? gap.colIndex
                : gap.colIndex + 1
              : activeColIndex + 1;
            cmds.insertColumn(loc.tablePath, insertAt);
          } else {
            const gap = refs.get('insertGap').row;
            const insertAt = gap
              ? gap.before
                ? gap.rowIndex
                : gap.rowIndex + 1
              : activeRowIndex + 1;
            cmds.insertRow(loc.tablePath, insertAt);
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
      resolveAxisIndex: (_axis, anchor, fallback) => {
        if (anchor && editor) {
          const entry = editor.read.nodes.get(anchor.key);
          if (entry) {
            const idx = entry[1].at(-1);
            if (typeof idx === 'number') return idx;
          }
        }
        return fallback;
      },
      rowCount,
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
