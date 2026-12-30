import type * as React from 'react';
import { useCallback, useRef } from 'react';

import { isElementNode, setProps } from '../../../../core';
import { TableMap } from '../../../../features/table';
import {
  getTableRowKeys,
  resolveDisplayTableColumnWidths,
  useIsomorphicLayoutEffect,
} from '../dom-utils';
import { syncPassiveTableColumnWidths } from '../passive-table';
import type { ResizeHandle } from '../types';
import { useResizeGesture } from '../use-resize';
import type { TableSurfaceContext } from './context';
import {
  getColumnEntriesFromMap,
  getContentTableRowsDom,
  paintLogicalTableIndicator,
  paintTableIndicatorLine,
  placeTableControlBox,
  sumColumnWidths,
  TABLE_SURFACE_MIN_COL_WIDTH,
  TABLE_SURFACE_MIN_ROW_HEIGHT,
} from './geometry';
import type { SurfacePlacement } from './placement';

export interface SurfaceResize {
  readonly autoFitColumn: (colIndex: number) => boolean;
  readonly commitColumnWidths: (nextWidths: readonly number[]) => boolean;
  readonly commitRowHeight: (rowIndex: number, nextHeight: number) => boolean;
  readonly computeResizedColumnWidths: (
    startWidths: readonly number[],
    colIndex: number,
    delta: number
  ) => number[];
  readonly startResizeSession: (
    event: React.PointerEvent<HTMLElement>,
    handle: ResizeHandle
  ) => void;
}

/** Manages column and row resize sessions and column auto-fit for a table surface. */
export function useSurfaceResize(
  ctx: TableSurfaceContext,
  placement: SurfacePlacement
): SurfaceResize {
  const {
    columnsResizable,
    controlColumnWidth,
    custom,
    deferColumnResize,
    editor,
    element,
    getTableLocation,
    readOnly,
    refs,
    setIsResizing,
    setRefreshTick,
    tableEl,
    wrapperEl,
  } = ctx;
  const { getRenderedWidths } = placement;

  const restoreCommittedResizeDom = useCallback(() => {
    if (!tableEl || !wrapperEl || !editor) return;
    const loc = getTableLocation();
    if (loc) {
      const liveTable = loc.element;
      const liveMap = TableMap.get(liveTable);
      const stored = resolveDisplayTableColumnWidths(liveTable, editor);
      const widths = Array.from({ length: liveMap.width }, (_, i) => {
        const w = stored?.[i];
        return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 120;
      });
      syncPassiveTableColumnWidths(
        tableEl,
        wrapperEl,
        liveTable,
        widths,
        null,
        undefined,
        editor
      );
      const rows = getContentTableRowsDom(tableEl);
      for (const row of refs.get('resizedRows')) {
        const idx = rows.indexOf(row);
        const rowNode = idx !== -1 ? liveTable.children[idx] : null;
        const h =
          rowNode && isElementNode(rowNode)
            ? (rowNode as { readonly height?: unknown }).height
            : undefined;
        if (typeof h === 'number' && h > 0) {
          row.style.setProperty('--tableRowMinHeight', `${h}px`);
        } else {
          row.style.removeProperty('--tableRowMinHeight');
        }
      }
    }
    refs.get('resizedRows').clear();
  }, [editor, getTableLocation, refs, tableEl, wrapperEl]);

  const computeResizedColumnWidths = useCallback(
    (
      startWidths: readonly number[],
      colIndex: number,
      delta: number
    ): number[] => {
      const initial = startWidths[colIndex] ?? 120;
      const adjacent = startWidths[colIndex + 1];
      const minW = TABLE_SURFACE_MIN_COL_WIDTH;
      const clampedWidth = Math.max(
        Math.min(minW, initial),
        Math.min(
          initial + delta,
          adjacent === undefined
            ? Number.POSITIVE_INFINITY
            : initial + adjacent - Math.min(minW, adjacent)
        )
      );
      const nextWidths = startWidths.map((w) => Math.max(1, Math.round(w)));
      nextWidths[colIndex] = Math.max(1, Math.round(clampedWidth));
      if (adjacent !== undefined) {
        nextWidths[colIndex + 1] = Math.max(
          1,
          Math.round(initial + adjacent - clampedWidth)
        );
      }
      return nextWidths;
    },
    []
  );

  const commitColumnWidths = useCallback(
    (nextWidths: readonly number[]): boolean => {
      if (!editor || readOnly) return false;
      const loc = getTableLocation();
      if (!loc) return false;
      const rounded = nextWidths.map((w) => Math.max(1, Math.round(w)));
      editor.update((tx) => {
        setProps(tx, loc.tableKey, {
          colSizes: rounded,
          columnWidths: rounded,
        });
      });
      return true;
    },
    [editor, getTableLocation, readOnly]
  );

  const commitRowHeight = useCallback(
    (rowIndex: number, nextHeight: number): boolean => {
      if (!editor || readOnly) return false;
      const loc = getTableLocation();
      if (!loc || rowIndex < 0 || rowIndex >= loc.element.children.length) {
        return false;
      }
      const rounded = Math.max(
        TABLE_SURFACE_MIN_ROW_HEIGHT,
        Math.round(nextHeight)
      );
      editor.update((tx) => {
        const rowKey = getTableRowKeys(tx, loc.tableKey)[rowIndex];
        if (rowKey) {
          setProps(tx, rowKey, { height: rounded });
        }
      });
      return true;
    },
    [editor, getTableLocation, readOnly]
  );

  const containerRef = useRef<HTMLDivElement | null>(wrapperEl);
  const tableElRef = useRef<HTMLTableElement | null>(tableEl);
  useIsomorphicLayoutEffect(() => {
    containerRef.current = wrapperEl;
    tableElRef.current = tableEl;
  }, [tableEl, wrapperEl]);

  const resizeWidths = useRef<number[]>([]);
  const startGesture = useResizeGesture({
    containerRef,
    element,
    onResize: (resize) => {
      custom?.onResize(resize);
      if (!tableEl || !wrapperEl || !element) return;
      if (resize.rowIndex !== undefined) {
        const row = getContentTableRowsDom(tableEl)[resize.rowIndex];
        if (row) {
          refs.get('resizedRows').add(row);
          row.style.setProperty(
            '--tableRowMinHeight',
            `${Math.max(
              TABLE_SURFACE_MIN_ROW_HEIGHT,
              Math.round(resize.height)
            )}px`
          );
        }
        return;
      }
      const { colIndex, width } = resize.columns[0];
      paintLogicalTableIndicator(
        deferColumnResize
          ? refs.get('dragIndicator')
          : refs.get('hoverIndicator'),
        tableEl,
        wrapperEl,
        controlColumnWidth +
          sumColumnWidths(resizeWidths.current, colIndex) +
          width
      );
      if (!deferColumnResize) {
        syncPassiveTableColumnWidths(
          tableEl,
          wrapperEl,
          element,
          resizeWidths.current,
          null,
          new Map(resize.columns.map((c) => [c.colIndex, c.width])),
          editor
        );
      }
    },
    onResizeEnd: () => {
      refs.set('resizing', false);
      setIsResizing(false);
      paintTableIndicatorLine(refs.get('dragIndicator'), null);
      paintTableIndicatorLine(refs.get('hoverIndicator'), null);
      restoreCommittedResizeDom();
      setRefreshTick((v) => v + 1);
      custom?.onResizeEnd();
    },
    tableRef: tableElRef,
  });

  const startResizeSession = useCallback(
    (event: React.PointerEvent<HTMLElement>, handle: ResizeHandle) => {
      if (!startGesture(event, handle)) return;
      const existingTimer = refs.get('closeTimer');
      if (existingTimer !== null) {
        clearTimeout(existingTimer);
      }
      refs.set('closeTimer', null);
      refs.set('resizing', true);
      refs.set('held', false);
      setIsResizing(true);
      refs.set('insertGap', { column: null, row: null });
      placeTableControlBox(refs.get('columnHandle'), null);
      placeTableControlBox(refs.get('columnInsert'), null);
      placeTableControlBox(refs.get('rowInsert'), null);
      paintTableIndicatorLine(refs.get('hoverIndicator'), null);
      if (handle.colIndex !== undefined) {
        resizeWidths.current = getRenderedWidths();
        paintLogicalTableIndicator(
          deferColumnResize
            ? refs.get('dragIndicator')
            : refs.get('hoverIndicator'),
          refs.get('table'),
          refs.get('wrapper'),
          controlColumnWidth +
            sumColumnWidths(resizeWidths.current, handle.colIndex + 1)
        );
      }
    },
    [
      controlColumnWidth,
      deferColumnResize,
      getRenderedWidths,
      refs,
      setIsResizing,
      startGesture,
    ]
  );

  const autoFitColumn = useCallback(
    (colIndex: number): boolean => {
      const t = refs.get('table');
      const w = refs.get('wrapper');
      if (!t || !w || !editor || !columnsResizable || readOnly) return false;
      const loc = getTableLocation();
      if (!loc) return false;
      const doc = t.ownerDocument;
      const win = doc.defaultView;
      if (!win) return false;

      const entries = getColumnEntriesFromMap(loc.element, colIndex).filter(
        (e) => e.col === colIndex && e.colSpan === 1
      );
      if (entries.length === 0) return false;

      const contentRows = getContentTableRowsDom(t);
      const domCells: HTMLTableCellElement[] = [];
      for (const entry of entries) {
        const tr = contentRows[entry.physRow];
        const cell = tr?.cells[entry.physCol];
        if (cell) domCells.push(cell);
      }
      if (domCells.length === 0) return false;

      const probe = doc.createElement('div');
      probe.style.cssText =
        'position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;width:max-content;white-space:nowrap;box-sizing:border-box;';

      const prepared = domCells.map((cell) => {
        const cellStyle = win.getComputedStyle(cell);
        const inner = cell.firstElementChild;
        const innerStyle =
          inner instanceof win.HTMLElement ? win.getComputedStyle(inner) : null;
        const horizontalChrome =
          Number.parseFloat(cellStyle.paddingLeft || '0') +
          Number.parseFloat(cellStyle.paddingRight || '0') +
          Number.parseFloat(cellStyle.borderLeftWidth || '0') +
          Number.parseFloat(cellStyle.borderRightWidth || '0') +
          Number.parseFloat(innerStyle?.paddingLeft || '0') +
          Number.parseFloat(innerStyle?.paddingRight || '0');
        const source = inner ?? cell;
        const clone = source.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll('[data-editor-root-chrome-ignore="true"]')
          .forEach((ignored) => ignored.remove());
        const item = doc.createElement('div');
        item.setAttribute(
          'style',
          `width:max-content;white-space:nowrap;font:${cellStyle.font};font-size:${cellStyle.fontSize};font-family:${cellStyle.fontFamily};font-weight:${cellStyle.fontWeight};letter-spacing:${cellStyle.letterSpacing};`
        );
        clone.setAttribute(
          'style',
          `${clone.getAttribute('style') ?? ''};width:max-content;padding:0;margin:0;`
        );
        item.append(clone);
        return { horizontalChrome, item };
      });

      let measuredMax = 0;
      probe.append(...prepared.map(({ item }) => item));
      doc.body.append(probe);
      try {
        for (const { horizontalChrome, item } of prepared) {
          measuredMax = Math.max(
            measuredMax,
            item.getBoundingClientRect().width + horizontalChrome
          );
        }
      } finally {
        probe.remove();
      }

      const containerWidth = w.clientWidth || t.parentElement?.clientWidth || 0;
      const maxFitWidth =
        containerWidth > 0
          ? Math.max(
              TABLE_SURFACE_MIN_COL_WIDTH,
              Math.min(480, Math.floor(containerWidth * 0.65))
            )
          : 480;
      const nextWidth = Math.round(
        Math.max(
          TABLE_SURFACE_MIN_COL_WIDTH,
          Math.min(maxFitWidth, measuredMax + 8)
        )
      );

      const nextWidths = getRenderedWidths().slice();
      if (colIndex < 0 || colIndex >= nextWidths.length) return false;
      nextWidths[colIndex] = nextWidth;
      return commitColumnWidths(nextWidths);
    },
    [
      columnsResizable,
      commitColumnWidths,
      editor,
      getRenderedWidths,
      getTableLocation,
      readOnly,
      refs,
    ]
  );

  return {
    autoFitColumn,
    commitColumnWidths,
    commitRowHeight,
    computeResizedColumnWidths,
    startResizeSession,
  };
}
