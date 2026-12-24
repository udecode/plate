import { useCallback } from 'react';

import { type Editor, isElementNode, nodesGet } from '../../../../core';
import { getColSpan, getRowSpan, TableMap } from '../../../../features/table';
import {
  isRtlDomElement,
  observeTableElementResize,
  useIsomorphicLayoutEffect,
} from '../dom-utils';
import type { ResolvedTableLocation, TableControlsPlaced } from '../types';
import type {
  ActiveEdgeTarget,
  SurfaceRefs,
  TableSurfaceContext,
} from './context';
import {
  getContentTableRowsDom,
  getElementTransformScale,
  measureTableWidths,
  paintTableIndicatorLine,
  placeTableControlBox,
  sumColumnWidths,
  TABLE_SURFACE_RESIZE_EDGE,
} from './geometry';

export interface SurfacePlacement {
  readonly columnAtClientX: (clientX: number) => number | null;
  readonly getRenderedWidths: () => number[];
  readonly hideControls: () => void;
  readonly readCellCoords: (cellEl: HTMLTableCellElement) => Readonly<{
    col: number;
    colSpan: number;
    row: number;
    rowSpan: number;
  }> | null;
  readonly refreshControls: () => void;
  readonly showControlsForEdge: (
    target: ActiveEdgeTarget
  ) => TableControlsPlaced | null;
}

type CellCoords = Readonly<{
  col: number;
  colSpan: number;
  row: number;
  rowSpan: number;
}>;

function readTableCellCoords(
  table: HTMLTableElement | null,
  cellEl: HTMLTableCellElement,
  editor: Editor | null,
  loc: ResolvedTableLocation | null
): CellCoords | null {
  if (!table) return null;
  const key = cellEl.getAttribute('data-editor-node-key');
  if (key && editor && loc) {
    const entry = nodesGet(editor, key);
    if (entry && entry[1].length === loc.tablePath.length + 2) {
      const physRow = entry[1][loc.tablePath.length] ?? 0;
      const physCol = entry[1][loc.tablePath.length + 1] ?? 0;
      const m = TableMap.get(loc.element);
      let ord = 0;
      for (let r = 0; r < loc.element.children.length; r += 1) {
        const rowNode = loc.element.children[r];
        if (!isElementNode(rowNode)) continue;
        for (let c = 0; c < rowNode.children.length; c += 1) {
          const cellNode = rowNode.children[c];
          if (!isElementNode(cellNode)) continue;
          if (r === physRow && c === physCol) {
            return {
              col: m.cellCols[ord] ?? physCol,
              colSpan: m.cellColSpans[ord] ?? getColSpan(cellNode),
              row: m.cellRows[ord] ?? physRow,
              rowSpan: m.cellRowSpans[ord] ?? getRowSpan(cellNode),
            };
          }
          ord += 1;
        }
      }
    }
  }
  const tr = cellEl.closest('tr');
  if (!tr) return null;
  const contentRows = getContentTableRowsDom(table);
  const rowIdx = contentRows.indexOf(tr);
  if (rowIdx === -1) return null;
  let colIdx = 0;
  for (const c of Array.from(tr.cells)) {
    if (c === cellEl) break;
    colIdx += c.colSpan || 1;
  }
  return {
    col: colIdx,
    colSpan: cellEl.colSpan || 1,
    row: rowIdx,
    rowSpan: cellEl.rowSpan || 1,
  };
}

function applyControlsPlacementForEdge(params: {
  readonly authoredPreview: boolean;
  readonly columnCount: number;
  readonly controlColumnWidth: number;
  readonly getRenderedWidths: () => number[];
  readonly hasMultiCellSelection: boolean;
  readonly hideControls: () => void;
  readonly readCellCoords: (cellEl: HTMLTableCellElement) => CellCoords | null;
  readonly readOnly: boolean;
  readonly refs: SurfaceRefs;
  readonly rowCount: number;
  readonly selectedColumnIndex: number | null;
  readonly tableGridLocked: boolean;
  readonly target: ActiveEdgeTarget;
}): TableControlsPlaced | null {
  const {
    authoredPreview,
    columnCount,
    controlColumnWidth,
    getRenderedWidths,
    hasMultiCellSelection,
    hideControls,
    readCellCoords,
    readOnly,
    refs,
    rowCount,
    selectedColumnIndex,
    tableGridLocked,
    target,
  } = params;
  const t = refs.get('table');
  const w = refs.get('wrapper');
  const info =
    t && w && target.cell.isConnected ? readCellCoords(target.cell) : null;
  if (!t || !w || !info) {
    hideControls();
    return null;
  }
  const rtl = isRtlDomElement(t);
  const widths = getRenderedWidths();
  const origin = w.getBoundingClientRect();
  const rect = target.cell.getBoundingClientRect();
  const tableRect = t.getBoundingClientRect();
  const scale = getElementTransformScale(w);
  const cellLeft = (rect.left - origin.left) / scale.x;
  const cellRight = (rect.right - origin.left) / scale.x;
  const cellTop = (rect.top - origin.top) / scale.y;
  const cellBottom = (rect.bottom - origin.top) / scale.y;
  const cellWidth = rect.width / scale.x;
  const cellHeight = rect.height / scale.y;
  const tableLeft = (tableRect.left - origin.left) / scale.x;
  const tableRight = (tableRect.right - origin.left) / scale.x;
  const tableTop = (tableRect.top - origin.top) / scale.y;
  const rowEl = target.cell.closest('tr');
  const atPageBreakStart =
    rowEl?.getAttribute('data-editor-page-break-start') === 'true';
  const nextRow =
    rowEl?.nextElementSibling ??
    (rowEl?.parentElement?.tagName === 'THEAD'
      ? t.tBodies[0]?.firstElementChild
      : null);
  const beforePageBreak =
    nextRow?.getAttribute('data-editor-page-gap-row') === 'true';
  const previousCol = target.colAtStart && info.col > 0;
  const previousRow = target.rowAtStart && info.row > 0 && !atPageBreakStart;
  const startX = rtl ? cellRight : cellLeft;
  const endX = rtl ? cellLeft : cellRight;
  const gripCol = target.gripCol ?? info.col;
  const gripRow = target.gripRow ?? info.row;
  const gripMiddle =
    controlColumnWidth +
    sumColumnWidths(widths, gripCol) +
    (widths[gripCol] ?? 0) / 2;

  const placed: TableControlsPlaced = {
    colIndex: previousCol ? info.col - 1 : info.col + info.colSpan - 1,
    columnX: previousCol ? startX : endX,
    gripCol,
    gripRow,
    rowIndex: previousRow ? info.row - 1 : info.row + info.rowSpan - 1,
  };
  refs.set('placed', placed);

  const topPad = atPageBreakStart ? 0 : TABLE_SURFACE_RESIZE_EDGE / 2;
  const bottomPad = beforePageBreak ? 0 : TABLE_SURFACE_RESIZE_EDGE / 2;
  placeTableControlBox(refs.get('columnResize'), {
    height: cellHeight + topPad + bottomPad,
    left: placed.columnX,
    top: cellTop - topPad,
  });
  placeTableControlBox(refs.get('rowResize'), {
    left: cellLeft,
    top:
      (previousRow ? cellTop : cellBottom) -
      (!previousRow && beforePageBreak ? TABLE_SURFACE_RESIZE_EDGE / 2 : 0),
    width: cellWidth,
  });

  const columnHandle = refs.get('columnHandle');
  if (refs.get('menuOpen')) {
    if (columnHandle) {
      columnHandle.dataset.tableColumnSelected = 'true';
    }
  } else {
    placeTableControlBox(
      columnHandle,
      refs.get('resizing')
        ? null
        : {
            left: rtl ? tableRight - gripMiddle : tableLeft + gripMiddle,
          }
    );
    if (columnHandle) {
      if (!refs.get('resizing') && selectedColumnIndex === gripCol) {
        columnHandle.dataset.tableColumnSelected = 'true';
      } else {
        delete columnHandle.dataset.tableColumnSelected;
      }
    }
  }

  const showInsert =
    !readOnly &&
    !authoredPreview &&
    !tableGridLocked &&
    !refs.get('resizing') &&
    !refs.get('columnDrag') &&
    !hasMultiCellSelection;
  if (showInsert) {
    const colGap =
      target.colAtStart && info.col === 0
        ? { before: true, colIndex: 0, x: startX }
        : previousCol
          ? { before: true, colIndex: info.col, x: startX }
          : info.col + info.colSpan < columnCount
            ? {
                before: false,
                colIndex: info.col + info.colSpan - 1,
                x: endX,
              }
            : null;
    if (colGap) {
      refs.get('insertGap').column = {
        before: colGap.before,
        colIndex: colGap.colIndex,
      };
      placeTableControlBox(refs.get('columnInsert'), {
        left: colGap.x,
        top: tableTop,
      });
    } else {
      refs.get('insertGap').column = null;
      placeTableControlBox(refs.get('columnInsert'), null);
    }

    const rowGap =
      target.rowAtStart && info.row === 0
        ? { before: true, rowIndex: 0, y: cellTop }
        : previousRow
          ? { before: true, rowIndex: info.row, y: cellTop }
          : info.row + info.rowSpan < rowCount
            ? {
                before: false,
                rowIndex: info.row + info.rowSpan - 1,
                y: cellBottom,
              }
            : null;
    if (rowGap) {
      refs.get('insertGap').row = {
        before: rowGap.before,
        rowIndex: rowGap.rowIndex,
      };
      const rowInsertY =
        !rowGap.before && beforePageBreak
          ? rowGap.y - Math.min(TABLE_SURFACE_RESIZE_EDGE, cellHeight / 2)
          : rowGap.y;
      placeTableControlBox(refs.get('rowInsert'), {
        left: rtl
          ? tableRight - controlColumnWidth
          : tableLeft + controlColumnWidth,
        top: rowInsertY,
      });
    } else {
      refs.get('insertGap').row = null;
      placeTableControlBox(refs.get('rowInsert'), null);
    }
  } else {
    refs.set('insertGap', { column: null, row: null });
    placeTableControlBox(refs.get('columnInsert'), null);
    placeTableControlBox(refs.get('rowInsert'), null);
  }

  return placed;
}

/** Positions table handles, insert gaps, and resize grips from DOM geometry. */
export function useSurfacePlacement(
  ctx: TableSurfaceContext
): SurfacePlacement {
  const {
    activeRowElement,
    activeRowKey,
    authoredPreview,
    baseColSizes,
    columnCount,
    columnsResizable,
    controlColumnWidth,
    editor,
    element,
    getTableLocation,
    hasMultiCellSelection,
    menuOpen,
    pageSlices,
    readOnly,
    refs,
    refreshTick,
    rowCount,
    rowsResizable,
    selectedColumnIndex,
    tableEl,
    tableGridLocked,
    wrapperEl,
  } = ctx;

  const getRenderedWidths = useCallback((): number[] => {
    const t = refs.get('table');
    const measured = t ? measureTableWidths(t, columnCount) : null;
    return measured ?? [...baseColSizes];
  }, [baseColSizes, columnCount, refs]);

  const columnAtClientX = useCallback(
    (clientX: number): number | null => {
      const t = refs.get('table');
      const widths = getRenderedWidths();
      if (!t || widths.length === 0) return null;
      const rect = t.getBoundingClientRect();
      const scaleX = getElementTransformScale(t).x;
      const offset =
        (isRtlDomElement(t) ? rect.right - clientX : clientX - rect.left) /
          scaleX -
        controlColumnWidth;
      let end = 0;
      for (let i = 0; i < widths.length; i += 1) {
        end += widths[i] ?? 0;
        if (offset < end) return i;
      }
      return widths.length - 1;
    },
    [controlColumnWidth, getRenderedWidths, refs]
  );

  const readCellCoords = useCallback(
    (cellEl: HTMLTableCellElement): CellCoords | null =>
      readTableCellCoords(
        refs.get('table'),
        cellEl,
        editor,
        getTableLocation()
      ),
    [editor, getTableLocation, refs]
  );

  const syncSelectedColHandle = useCallback(
    (colIndex: number): boolean => {
      const t = refs.get('table');
      const w = refs.get('wrapper');
      const handle = refs.get('columnHandle');
      if (!t || !w || !handle) return false;
      const widths = getRenderedWidths();
      if (colIndex < 0 || colIndex >= widths.length) return false;
      const rtl = isRtlDomElement(t);
      const origin = w.getBoundingClientRect();
      const tableRect = t.getBoundingClientRect();
      const scaleX = getElementTransformScale(w).x;
      const gripMiddle =
        controlColumnWidth +
        sumColumnWidths(widths, colIndex) +
        (widths[colIndex] ?? 0) / 2;
      placeTableControlBox(handle, {
        left: rtl
          ? (tableRect.right - origin.left) / scaleX - gripMiddle
          : (tableRect.left - origin.left) / scaleX + gripMiddle,
      });
      handle.dataset.tableColumnSelected = 'true';
      return true;
    },
    [controlColumnWidth, getRenderedWidths, refs]
  );

  const hideControls = useCallback(() => {
    refs.set('placed', null);
    refs.set('insertGap', { column: null, row: null });
    placeTableControlBox(refs.get('columnResize'), null);
    placeTableControlBox(refs.get('rowResize'), null);
    placeTableControlBox(refs.get('columnInsert'), null);
    placeTableControlBox(refs.get('rowInsert'), null);
    const columnHandle = refs.get('columnHandle');
    if (refs.get('menuOpen')) {
      if (columnHandle) {
        columnHandle.dataset.tableColumnSelected = 'true';
      }
    } else if (
      selectedColumnIndex !== null &&
      !refs.get('resizing') &&
      !refs.get('held') &&
      syncSelectedColHandle(selectedColumnIndex)
    ) {
      // Keep selected column handle visible.
    } else {
      if (columnHandle) {
        delete columnHandle.dataset.tableColumnSelected;
      }
      placeTableControlBox(columnHandle, null);
    }
    paintTableIndicatorLine(refs.get('hoverIndicator'), null);
  }, [refs, selectedColumnIndex, syncSelectedColHandle]);

  const showControlsForEdge = useCallback(
    (target: ActiveEdgeTarget): TableControlsPlaced | null =>
      applyControlsPlacementForEdge({
        authoredPreview,
        columnCount,
        controlColumnWidth,
        getRenderedWidths,
        hasMultiCellSelection,
        hideControls,
        readCellCoords,
        readOnly,
        refs,
        rowCount,
        selectedColumnIndex,
        tableGridLocked,
        target,
      }),
    [
      authoredPreview,
      columnCount,
      controlColumnWidth,
      getRenderedWidths,
      hasMultiCellSelection,
      hideControls,
      readCellCoords,
      readOnly,
      refs,
      rowCount,
      selectedColumnIndex,
      tableGridLocked,
    ]
  );

  const refreshControls = useCallback(() => {
    if (refs.get('columnDrag')) return;
    if (!columnsResizable) {
      paintTableIndicatorLine(refs.get('hoverIndicator'), null);
    }
    if (refs.get('held') && !refs.get('resizing')) {
      hideControls();
      return;
    }
    const activeEdge = refs.get('activeEdge');
    if (activeEdge) {
      showControlsForEdge(activeEdge);
    } else {
      hideControls();
    }
  }, [columnsResizable, hideControls, refs, showControlsForEdge]);

  useIsomorphicLayoutEffect(() => {
    refreshControls();
  }, [
    baseColSizes,
    columnsResizable,
    element,
    hasMultiCellSelection,
    menuOpen,
    pageSlices,
    refreshControls,
    refreshTick,
    rowsResizable,
    selectedColumnIndex,
  ]);

  // Position rowHandleSlotProps at active row vertical center
  useIsomorphicLayoutEffect(() => {
    const slotEl = refs.get('rowHandleSlot');
    if (!slotEl || !tableEl || !wrapperEl) return undefined;
    if (!activeRowKey || !activeRowElement) {
      slotEl.style.visibility = 'hidden';
      return undefined;
    }

    const measure = () => {
      const rows = getContentTableRowsDom(tableEl);
      const rowEl = rows.find(
        (candidate) =>
          candidate.getAttribute('data-editor-node-key') ===
            String(activeRowKey) ||
          candidate.getAttribute('data-node-key') === String(activeRowKey)
      );
      if (!rowEl) {
        slotEl.style.visibility = 'hidden';
        return;
      }
      const wrapperRect = wrapperEl.getBoundingClientRect();
      const rowRect = rowEl.getBoundingClientRect();
      const scaleY = getElementTransformScale(wrapperEl).y;
      slotEl.style.top = `${(rowRect.top - wrapperRect.top + rowRect.height / 2) / scaleY}px`;
      slotEl.style.visibility = 'visible';
    };

    measure();
    const stopResize = observeTableElementResize([tableEl, wrapperEl], measure);
    return () => {
      stopResize();
    };
  }, [activeRowElement, activeRowKey, element, refs, tableEl, wrapperEl]);

  return {
    columnAtClientX,
    getRenderedWidths,
    hideControls,
    readCellCoords,
    refreshControls,
    showControlsForEdge,
  };
}
