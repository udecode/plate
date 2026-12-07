'use client';

import React from 'react';

import type { NodeKey, Path } from '../..';
import {
  createGridWindowMap,
  type GridCellCoord,
  type GridCellSpan,
  type GridMissingRange,
  type GridRowPageBreakPush,
  type GridTrackInput,
  type GridWindowMap,
  type GridWindowSnapshot,
} from '../../core/grid-window-map';
import type { AnyEditor } from '../../interfaces/editor';
import {
  useClaimEditableDOMCommit,
  useClaimEditableDOMInsertionCommit,
  useEditableDOMRuntime,
} from '../hooks/use-claim-editable-dom-commit';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { requestMeasure } from '../request-measure';
import {
  registerVirtualizedGridHost,
  registerVirtualizedGridHostByKey,
  type VirtualizedGridHost,
} from '../viewport-bridge';
import {
  buildGridCellDOMProps,
  buildGridColSpacerDOMProps,
  buildGridRowSpacerDOMProps,
  extractSelectionCellsForGrid,
  readEditorRowTracks,
  readScrollerOriginOffset,
  reconcileGridWindowMap,
  registerGridCoverageBoundaries,
  sameCell,
  sameSpans,
  sameTrackInputs,
  useGridPrinting,
} from './grid-window-helpers.internal';

/** Configuration options for `useGridWindow`. */
export type UseGridWindowOptions = Readonly<{
  activeCell?: GridCellCoord | null;
  colCount?: number;
  colOverscan?: number;
  cols?: readonly GridTrackInput[];
  /** Optional horizontal scroll element when columns scroll independently from vertical scroll. */
  colScrollElement?: HTMLElement | null;
  defaultColWidth?: number;
  defaultRowHeight?: number;
  /** Optional editor + grid element path for selection retention, nested `DOMCoverage`, and `PaginationSurface` bridging. */
  editor?: AnyEditor | null;
  enabled?: boolean;
  gridPath?: Path | null;
  onActiveCellChange?: (cell: GridCellCoord | null) => void;
  onWindowChange?: (snapshot: GridWindowSnapshot) => void;
  pinnedCols?: number;
  pinnedRows?: number;
  /** Maximum total cells expanded synchronously during print (`beforeprint`/`matchMedia('print')`). Default: `5_000`. */
  printCellBudget?: number;
  retainedCells?: readonly GridCellCoord[];
  rowCount?: number;
  rowOverscan?: number;
  rows?: readonly GridTrackInput[];
  /** Optional vertical scroll element; falls back to `scrollElement`. */
  rowScrollElement?: HTMLElement | null;
  /** Shared scroll element for both axes when `rowScrollElement`/`colScrollElement` are omitted. */
  scrollElement?: HTMLElement | null;
  spans?: readonly GridCellSpan[];
  tableRef?: React.RefObject<HTMLElement | null>;
}>;

/** DOM attributes and handlers returned by `useGridWindow().getCellProps(row, col)`. */
export type GridCellDOMProps = Readonly<{
  /** Omitted inside a live `<EditorContent />` so cells inherit `[data-editor="true"]`; `true` on focus and `false` when inactive in standalone sheets. */
  contentEditable?: boolean;
  'data-editor-grid-cell': string;
  'data-editor-grid-cell-editing'?: 'true';
  onBlur: React.FocusEventHandler<HTMLElement>;
  onCompositionEnd: React.CompositionEventHandler<HTMLElement>;
  onCompositionStart: React.CompositionEventHandler<HTMLElement>;
  onFocus: React.FocusEventHandler<HTMLElement>;
  onKeyDown: React.KeyboardEventHandler<HTMLElement>;
  onPointerDown: React.PointerEventHandler<HTMLElement>;
  suppressContentEditableWarning?: boolean;
  /** Focusable roving tabIndex (`0 | -1`) on standalone sheets; omitted inside `<EditorContent />` so `[data-editor="true"]` keeps native focus. */
  tabIndex?: 0 | -1;
}>;

/** DOM attributes returned by `getRowSpacerProps` and `getColSpacerProps` for table/grid spacers. */
export type GridSpacerDOMProps = Readonly<{
  'aria-hidden': true;
  contentEditable: false;
  'data-editor-dom-coverage-boundary': string;
  'data-editor-dom-coverage-edge': 'owner';
  'data-editor-root-chrome-ignore': 'true';
  'data-editor-viewport-boundary': 'true';
  'data-editor-viewport-spacer': 'true';
  style: React.CSSProperties;
}>;

/** Return value of `useGridWindow`. */
export type UseGridWindowResult = Readonly<{
  activeCell: GridCellCoord | null;
  composingCell: GridCellCoord | null;
  getCellProps: (row: number, col: number) => GridCellDOMProps;
  getColSpacerProps: (range: GridMissingRange) => GridSpacerDOMProps;
  getRowSpacerProps: (range: GridMissingRange) => GridSpacerDOMProps;
  isCellEditable: (row: number, col: number) => boolean;
  map: GridWindowMap;
  measureCol: (col: number, expectedKey: NodeKey, width: number) => void;
  measureRow: (row: number, expectedKey: NodeKey, height: number) => void;
  scrollToCell: (
    row: number,
    col: number,
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
  setActiveCell: (cell: GridCellCoord | null) => void;
  setScrollWindow: (
    viewport: Readonly<{
      scrollLeft: number;
      scrollTop: number;
      viewportHeight: number;
      viewportWidth: number;
    }>
  ) => void;
  window: GridWindowSnapshot;
}>;

const DEFAULT_PRINT_CELL_BUDGET = 5000;
const DEFAULT_VIEWPORT_HEIGHT = 600;
const DEFAULT_VIEWPORT_WIDTH = 960;

/**
 * Pure-TS 2D grid virtualization hook over `GridWindowMap`:
 * - Keeps mounted cell counts bounded (`[rowStart..rowEnd] x [colStart..colEnd]`)
 *   across up to 50,000+ rows x 50+ columns.
 * - Inside a live `<EditorContent />`: mounted cells inherit `[data-editor="true"]`
 *   (zero `FOREIGN_CONTENTEDITABLE_SELECTOR` mismatch), claims React scroll commits
 *   to prevent `DOMIntegrityObserver` noise, retains `#23` selection/composing cells,
 *   registers nested `DOMCoverage` boundaries & materialization, and bridges two-way
 *   row page breaks with `<PaginationSurface />`.
 * - Outside `<EditorContent />` (standalone record/sheet grids): promotes cells to
 *   native `contentEditable={true}` on focus/click/keydown while keeping inactive
 *   mounted cells `contentEditable={false}`.
 */
export const useGridWindow = (
  options: UseGridWindowOptions
): UseGridWindowResult => {
  const {
    activeCell: controlledActiveCell,
    colCount,
    colOverscan = 1,
    cols,
    colScrollElement,
    defaultColWidth = 120,
    defaultRowHeight = 36,
    editor = null,
    enabled = true,
    gridPath = null,
    onActiveCellChange,
    onWindowChange,
    pinnedCols = 0,
    pinnedRows = 0,
    printCellBudget = DEFAULT_PRINT_CELL_BUDGET,
    retainedCells,
    rowCount,
    rowOverscan = 2,
    rows,
    rowScrollElement,
    scrollElement = null,
    spans,
    tableRef,
  } = options;

  const editableRuntime = useEditableDOMRuntime();
  const isInsideEditableRuntime = editableRuntime !== null;

  useClaimEditableDOMCommit();
  useClaimEditableDOMInsertionCommit(isInsideEditableRuntime);
  const gridId = React.useId();
  const boundaryPrefix = `grid-window:${gridId}`;

  const rowScroller = rowScrollElement ?? scrollElement;
  const colScroller = colScrollElement ?? scrollElement;
  const printing = useGridPrinting(tableRef, rowScroller, colScroller);
  const scrollTargetsRef = React.useRef<{
    col: HTMLElement | null;
    row: HTMLElement | null;
  }>({ col: colScroller, row: rowScroller });

  useIsomorphicLayoutEffect(() => {
    scrollTargetsRef.current = { col: colScroller, row: rowScroller };
  }, [colScroller, rowScroller]);

  const [internalActiveCell, setInternalActiveCell] =
    React.useState<GridCellCoord | null>(null);
  const [composingCell, setComposingCell] =
    React.useState<GridCellCoord | null>(null);
  const [promotedCells, setPromotedCells] = React.useState<
    readonly GridCellCoord[]
  >([]);
  const [selectionCells, setSelectionCells] = React.useState<
    readonly GridCellCoord[]
  >(() => extractSelectionCellsForGrid(editor, gridPath, spans));

  const blurredWhileComposingRef = React.useRef(false);

  const activeCell =
    controlledActiveCell !== undefined
      ? controlledActiveCell
      : internalActiveCell;

  const setActiveCell = React.useCallback(
    (next: GridCellCoord | null) => {
      if (controlledActiveCell === undefined) {
        setInternalActiveCell((prev) => (sameCell(prev, next) ? prev : next));
      }
      onActiveCellChange?.(next);
    },
    [controlledActiveCell, onActiveCellChange]
  );

  // Track `GridWindowMap` and active pagination pushes in React state.
  // Reconcile structural prop updates incrementally inside a layout effect so
  // inline array props never loop, measured track sizes survive, and synthetic
  // row keys stay stable across count updates.
  const [gridState, setGridState] = React.useState<{
    map: GridWindowMap;
    paged: boolean;
    pushes: readonly GridRowPageBreakPush[];
  }>(() => {
    const derivedRows = rows ?? readEditorRowTracks(editor, gridPath, rowCount);

    return {
      map: createGridWindowMap({
        ...(colCount !== undefined ? { colCount } : {}),
        ...(cols !== undefined ? { cols } : {}),
        defaultColWidth,
        defaultRowHeight,
        pinnedCols,
        pinnedRows,
        ...(derivedRows !== undefined
          ? { rows: derivedRows }
          : rowCount !== undefined
            ? { rowCount }
            : {}),
        ...(spans !== undefined ? { spans } : {}),
      }),
      paged: false,
      pushes: [],
    };
  });

  const measuredRowKeysRef = React.useRef<Set<NodeKey>>(new Set());
  const measuredColKeysRef = React.useRef<Set<NodeKey>>(new Set());

  const prevStructRef = React.useRef({
    colCount,
    cols,
    defaultColWidth,
    defaultRowHeight,
    editor,
    gridPath,
    pinnedCols,
    pinnedRows,
    rowCount,
    rows,
    spans,
  });

  const derivedEditorRowTracks = React.useMemo(
    () =>
      rows === undefined
        ? readEditorRowTracks(editor, gridPath, rowCount)
        : undefined,
    [editor, gridPath, rowCount, rows]
  );

  useIsomorphicLayoutEffect(() => {
    const prev = prevStructRef.current;
    const rowsChanged = !sameTrackInputs(prev.rows, rows);
    const colsChanged = !sameTrackInputs(prev.cols, cols);
    const spansChanged = !sameSpans(prev.spans, spans);
    const rowCountChanged = prev.rowCount !== rowCount;
    const colCountChanged = prev.colCount !== colCount;
    const defaultRowChanged = prev.defaultRowHeight !== defaultRowHeight;
    const defaultColChanged = prev.defaultColWidth !== defaultColWidth;
    const pinnedChanged =
      prev.pinnedRows !== pinnedRows || prev.pinnedCols !== pinnedCols;
    const editorOrPathChanged =
      prev.editor !== editor ||
      (prev.gridPath?.join(',') ?? '') !== (gridPath?.join(',') ?? '');
    const editorRowKeysChanged =
      derivedEditorRowTracks !== undefined &&
      (derivedEditorRowTracks.length !== gridState.map.rowCount ||
        derivedEditorRowTracks.some(
          (track, idx) => gridState.map.rowKeyAt(idx) !== track.key
        ));

    if (
      !rowsChanged &&
      !colsChanged &&
      !spansChanged &&
      !rowCountChanged &&
      !colCountChanged &&
      !defaultRowChanged &&
      !defaultColChanged &&
      !pinnedChanged &&
      !editorOrPathChanged &&
      !editorRowKeysChanged
    ) {
      return;
    }

    prevStructRef.current = {
      colCount,
      cols,
      defaultColWidth,
      defaultRowHeight,
      editor,
      gridPath,
      pinnedCols,
      pinnedRows,
      rowCount,
      rows,
      spans,
    };

    setGridState((state) => {
      let next = reconcileGridWindowMap(state.map, {
        colCount,
        colCountChanged,
        cols,
        colsChanged,
        defaultColChanged,
        defaultColWidth,
        defaultRowChanged,
        defaultRowHeight,
        derivedEditorRowTracks,
        editorOrPathChanged,
        editorRowKeysChanged,
        gridId,
        measuredColKeys: measuredColKeysRef.current,
        measuredRowKeys: measuredRowKeysRef.current,
        pinnedChanged,
        pinnedCols,
        pinnedRows,
        rowCount,
        rowCountChanged,
        rows,
        rowsChanged,
        spans,
        spansChanged,
      });

      if (state.paged && next !== state.map) {
        next = next.applyRowPageBreakPushes(state.pushes, true);
      }

      return next === state.map ? state : { ...state, map: next };
    });
  }, [
    colCount,
    cols,
    defaultColWidth,
    defaultRowHeight,
    derivedEditorRowTracks,
    editor,
    gridId,
    gridPath,
    gridState.map,
    pinnedCols,
    pinnedRows,
    rowCount,
    rows,
    spans,
  ]);

  // Synchronously clamp `mapState` on render whenever `rowCount`/`colCount` or
  // `rows`/`cols` shrink so consumers never observe out-of-bounds indices for
  // one frame before the layout effect reconciles state.
  const targetRowCount = rows ? rows.length : rowCount;
  const targetColCount = cols ? cols.length : colCount;
  const mapState = React.useMemo(() => {
    let cur = gridState.map;

    if (targetRowCount !== undefined && targetRowCount < cur.rowCount) {
      cur = cur.spliceRows(
        Math.max(0, targetRowCount),
        cur.rowCount - Math.max(0, targetRowCount)
      );
    }
    if (targetColCount !== undefined && targetColCount < cur.colCount) {
      cur = cur.spliceCols(
        Math.max(0, targetColCount),
        cur.colCount - Math.max(0, targetColCount)
      );
    }

    return cur;
  }, [gridState.map, targetColCount, targetRowCount]);
  const setMapState = React.useCallback(
    (updater: (prev: GridWindowMap) => GridWindowMap) => {
      setGridState((prev) => {
        const nextMap = updater(prev.map);

        return nextMap === prev.map ? prev : { ...prev, map: nextMap };
      });
    },
    []
  );

  const [scrollState, setScrollState] = React.useState(() => ({
    scrollLeft: colScroller?.scrollLeft ?? 0,
    scrollTop: rowScroller?.scrollTop ?? 0,
    viewportHeight:
      rowScroller && rowScroller.clientHeight > 0
        ? rowScroller.clientHeight
        : DEFAULT_VIEWPORT_HEIGHT,
    viewportWidth:
      colScroller && colScroller.clientWidth > 0
        ? colScroller.clientWidth
        : DEFAULT_VIEWPORT_WIDTH,
  }));

  const setScrollWindow = React.useCallback(
    (
      viewport: Readonly<{
        scrollLeft: number;
        scrollTop: number;
        viewportHeight: number;
        viewportWidth: number;
      }>
    ) => {
      editableRuntime?.claimReactCommit();
      setScrollState((prev) =>
        prev.scrollTop === viewport.scrollTop &&
        prev.scrollLeft === viewport.scrollLeft &&
        prev.viewportHeight === viewport.viewportHeight &&
        prev.viewportWidth === viewport.viewportWidth
          ? prev
          : {
              scrollLeft: Math.max(0, viewport.scrollLeft),
              scrollTop: Math.max(0, viewport.scrollTop),
              viewportHeight: Math.max(1, viewport.viewportHeight),
              viewportWidth: Math.max(1, viewport.viewportWidth),
            }
      );
    },
    [editableRuntime]
  );

  // Subscribe to dual-axis DOM scroll and resize events.
  useIsomorphicLayoutEffect(() => {
    const activeRow = enabled ? rowScroller : null;
    const activeCol =
      enabled && colScroller && colScroller !== rowScroller
        ? colScroller
        : null;

    const readViewport = () => {
      const tableEl = tableRef?.current;
      const rowOffset = readScrollerOriginOffset(rowScroller, tableEl);
      const colOffset =
        colScroller === rowScroller
          ? rowOffset
          : readScrollerOriginOffset(colScroller, tableEl);

      setScrollState((prev) => {
        const nextTop = rowScroller
          ? Math.max(0, rowScroller.scrollTop - rowOffset.top)
          : prev.scrollTop;
        const nextLeft = colScroller
          ? Math.max(0, colScroller.scrollLeft - colOffset.left)
          : prev.scrollLeft;
        const nextHeight =
          rowScroller && rowScroller.clientHeight > 0
            ? rowScroller.clientHeight
            : DEFAULT_VIEWPORT_HEIGHT;
        const nextWidth =
          colScroller && colScroller.clientWidth > 0
            ? colScroller.clientWidth
            : DEFAULT_VIEWPORT_WIDTH;

        if (
          prev.scrollTop === nextTop &&
          prev.scrollLeft === nextLeft &&
          prev.viewportHeight === nextHeight &&
          prev.viewportWidth === nextWidth
        ) {
          return prev;
        }

        editableRuntime?.claimReactCommit();

        return {
          scrollLeft: Math.max(0, nextLeft),
          scrollTop: Math.max(0, nextTop),
          viewportHeight: Math.max(1, nextHeight),
          viewportWidth: Math.max(1, nextWidth),
        };
      });
    };

    const primary = activeRow ?? activeCol;
    const view = primary?.ownerDocument.defaultView;
    const RO =
      view?.ResizeObserver ??
      (typeof ResizeObserver === 'undefined' ? null : ResizeObserver);
    const observer = primary && RO ? new RO(readViewport) : null;

    if (primary) {
      readViewport();
    }
    activeRow?.addEventListener('scroll', readViewport, { passive: true });
    activeCol?.addEventListener('scroll', readViewport, { passive: true });
    if (activeRow) observer?.observe(activeRow);
    if (activeCol) observer?.observe(activeCol);

    return () => {
      activeRow?.removeEventListener('scroll', readViewport);
      activeCol?.removeEventListener('scroll', readViewport);
      observer?.disconnect();
    };
  }, [colScroller, editableRuntime, enabled, rowScroller, tableRef]);

  // Subscribe to `#23` grid / range selection changes inside `gridPath`.
  const spansRef = React.useRef(spans);

  useIsomorphicLayoutEffect(() => {
    spansRef.current = spans;
  }, [spans]);

  useIsomorphicLayoutEffect(() => {
    if (!editor || !gridPath || gridPath.length === 0) {
      setSelectionCells((prev) => (prev.length === 0 ? prev : []));
      return undefined;
    }

    const sync = () => {
      const next = extractSelectionCellsForGrid(
        editor,
        gridPath,
        spansRef.current
      );

      setSelectionCells((prev) => {
        if (
          prev.length === next.length &&
          prev.every((cell, idx) => sameCell(cell, next[idx]))
        ) {
          return prev;
        }

        return next;
      });
    };

    sync();

    return editor.subscribeCommit(({ changed, selectionChanged }) => {
      if (!selectionChanged && !changed.hasAny('selection')) return;
      sync();
    });
  }, [editor, gridPath]);

  const allRetainedCells = React.useMemo(() => {
    const combined: GridCellCoord[] = [];

    if (activeCell) combined.push(activeCell);
    if (composingCell) combined.push(composingCell);
    for (const cell of selectionCells) combined.push(cell);
    for (const cell of promotedCells) combined.push(cell);
    if (retainedCells) {
      for (const cell of retainedCells) combined.push(cell);
    }

    return combined;
  }, [activeCell, composingCell, promotedCells, retainedCells, selectionCells]);

  const expandAllForPrint =
    printing &&
    mapState.rowCount * mapState.colCount <= Math.max(0, printCellBudget);

  const snapshot = React.useMemo<GridWindowSnapshot>(() => {
    if (!enabled || expandAllForPrint) {
      return mapState.window({
        colOverscan: mapState.colCount,
        retainedCells: allRetainedCells,
        rowOverscan: mapState.rowCount,
        scrollLeft: 0,
        scrollTop: 0,
        viewportHeight: Math.max(1, mapState.totalHeight),
        viewportWidth: Math.max(1, mapState.totalWidth),
      });
    }

    return mapState.window({
      colOverscan,
      retainedCells: allRetainedCells,
      rowOverscan,
      scrollLeft: scrollState.scrollLeft,
      scrollTop: scrollState.scrollTop,
      viewportHeight: scrollState.viewportHeight,
      viewportWidth: scrollState.viewportWidth,
    });
  }, [
    allRetainedCells,
    colOverscan,
    enabled,
    expandAllForPrint,
    mapState,
    rowOverscan,
    scrollState.scrollLeft,
    scrollState.scrollTop,
    scrollState.viewportHeight,
    scrollState.viewportWidth,
  ]);

  const onWindowChangeRef = React.useRef(onWindowChange);

  useIsomorphicLayoutEffect(() => {
    onWindowChangeRef.current = onWindowChange;
  }, [onWindowChange]);

  React.useEffect(() => {
    onWindowChangeRef.current?.(snapshot);
  }, [snapshot]);

  // Batched identity-checked measurements via `#17` `requestMeasure` (or microtask standalone).
  const pendingRowMeasuresRef = React.useRef<
    Map<number, { expectedKey: NodeKey; height: number }>
  >(new Map());
  const pendingColMeasuresRef = React.useRef<
    Map<number, { expectedKey: NodeKey; width: number }>
  >(new Map());
  const measureScheduledRef = React.useRef(false);

  const flushMeasurements = React.useCallback(() => {
    measureScheduledRef.current = false;
    const rowBatch = pendingRowMeasuresRef.current;
    const colBatch = pendingColMeasuresRef.current;

    if (rowBatch.size === 0 && colBatch.size === 0) return;

    const rowUpdates = Array.from(rowBatch.entries()).map(([row, entry]) => ({
      expectedKey: entry.expectedKey,
      height: entry.height,
      row,
    }));
    const colUpdates = Array.from(colBatch.entries()).map(([col, entry]) => ({
      col,
      expectedKey: entry.expectedKey,
      width: entry.width,
    }));

    rowBatch.clear();
    colBatch.clear();

    for (const u of rowUpdates) {
      measuredRowKeysRef.current.add(u.expectedKey);
    }
    for (const u of colUpdates) {
      measuredColKeysRef.current.add(u.expectedKey);
    }
    editableRuntime?.claimReactCommit();
    setMapState((prev) => {
      let next = prev;

      if (rowUpdates.length > 0) next = next.setRowsMeasured(rowUpdates);
      if (colUpdates.length > 0) next = next.setColsMeasured(colUpdates);

      return next;
    });
  }, [editableRuntime, setMapState]);

  const scheduleMeasureFlush = React.useCallback(() => {
    if (measureScheduledRef.current) return;
    measureScheduledRef.current = true;
    if (editor) {
      requestMeasure(editor, {
        key: `${boundaryPrefix}:measure`,
        read: () => null,
        write: () => {
          flushMeasurements();
        },
      });
    } else {
      queueMicrotask(flushMeasurements);
    }
  }, [boundaryPrefix, editor, flushMeasurements]);

  const measureRow = React.useCallback(
    (row: number, expectedKey: NodeKey, height: number) => {
      if (!Number.isFinite(height) || height <= 0) return;
      pendingRowMeasuresRef.current.set(row, { expectedKey, height });
      scheduleMeasureFlush();
    },
    [scheduleMeasureFlush]
  );

  const measureCol = React.useCallback(
    (col: number, expectedKey: NodeKey, width: number) => {
      if (!Number.isFinite(width) || width <= 0) return;
      pendingColMeasuresRef.current.set(col, { expectedKey, width });
      scheduleMeasureFlush();
    },
    [scheduleMeasureFlush]
  );

  const scrollToCell = React.useCallback(
    (
      row: number,
      col: number,
      align: 'auto' | 'center' | 'end' | 'start' = 'auto'
    ): boolean => {
      const target = mapState.scrollTargetForCell(row, col, {
        align,
        scrollLeft: scrollState.scrollLeft,
        scrollTop: scrollState.scrollTop,
        viewportHeight: scrollState.viewportHeight,
        viewportWidth: scrollState.viewportWidth,
      });

      if (!target) return false;

      const { col: colEl, row: rowEl } = scrollTargetsRef.current;
      const tableEl = tableRef?.current;

      if (rowEl) {
        const rowOffset = readScrollerOriginOffset(rowEl, tableEl);

        rowEl.scrollTop = rowOffset.top + target.scrollTop;
      }
      if (colEl) {
        const colOffset = readScrollerOriginOffset(colEl, tableEl);

        colEl.scrollLeft = colOffset.left + target.scrollLeft;
      }
      setScrollWindow({
        scrollLeft: target.scrollLeft,
        scrollTop: target.scrollTop,
        viewportHeight: scrollState.viewportHeight,
        viewportWidth: scrollState.viewportWidth,
      });

      return true;
    },
    [
      mapState,
      scrollState.scrollLeft,
      scrollState.scrollTop,
      scrollState.viewportHeight,
      scrollState.viewportWidth,
      setScrollWindow,
      tableRef,
    ]
  );

  // Register nested `DOMCoverage` boundaries for omitted row and column ranges + own materialize handler.
  const coverage = editableRuntime?.domCoverage;
  const gridNodeKey = React.useMemo<NodeKey | null>(() => {
    if (!editor || !gridPath || gridPath.length === 0) return null;

    return editor.read((state) => state.key(gridPath)) ?? null;
  }, [editor, gridPath]);

  useIsomorphicLayoutEffect(() => {
    if (!coverage || !enabled || !gridPath || gridPath.length === 0) {
      return undefined;
    }

    return registerGridCoverageBoundaries({
      boundaryPrefix,
      coverage,
      editableRuntime,
      editor,
      gridNodeKey,
      gridPath,
      mapState,
      scrollToCell,
      setPromotedCells,
      snapshot,
      spansRef,
    });
  }, [
    boundaryPrefix,
    coverage,
    editableRuntime,
    editor,
    enabled,
    gridNodeKey,
    gridPath,
    mapState,
    scrollToCell,
    snapshot,
  ]);

  // Register bidirectional `VirtualizedGridHost` for `PaginationSurface` and `#23` selection decorations.
  const hostListenersRef = React.useRef<Set<() => void>>(new Set());
  const latestStateRef = React.useRef({
    mapState,
    pinnedRows,
    snapshot,
    spans: spans ?? [],
  });

  useIsomorphicLayoutEffect(() => {
    latestStateRef.current = {
      mapState,
      pinnedRows,
      snapshot,
      spans: spans ?? [],
    };
  }, [mapState, pinnedRows, snapshot, spans]);

  React.useEffect(() => {
    for (const listener of hostListenersRef.current) {
      listener();
    }
  }, [mapState, snapshot]);

  useIsomorphicLayoutEffect(() => {
    const cleanups: Array<() => void> = [];
    const tableEl = tableRef?.current;
    const hostObject: VirtualizedGridHost = Object.freeze({
      applyRowPageBreaks: (pushes, paged) => {
        setGridState((prev) => {
          const nextMap = prev.map.applyRowPageBreakPushes(pushes, paged);

          return nextMap === prev.map && prev.paged === paged
            ? prev
            : { ...prev, map: nextMap, paged, pushes };
        });
      },
      getGridWindowMap: () => latestStateRef.current.mapState,
      getPinnedRowCount: () => latestStateRef.current.pinnedRows,
      getSpans: () => latestStateRef.current.spans,
      getWindowSnapshot: () => latestStateRef.current.snapshot,
      subscribe: (listener) => {
        hostListenersRef.current.add(listener);

        return () => {
          hostListenersRef.current.delete(listener);
        };
      },
    });

    if (tableEl) {
      tableEl.setAttribute('data-editor-grid-virtualized', 'true');
      cleanups.push(() => {
        tableEl.removeAttribute('data-editor-grid-virtualized');
      });
      cleanups.push(registerVirtualizedGridHost(tableEl, hostObject));
    }
    if (editor && gridNodeKey) {
      cleanups.push(
        registerVirtualizedGridHostByKey(editor, gridNodeKey, hostObject)
      );
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [editor, gridNodeKey, tableRef]);

  const isCellEditable = React.useCallback(
    (row: number, col: number): boolean => {
      if (isInsideEditableRuntime) {
        return true;
      }

      return (
        sameCell(activeCell, { col, row }) ||
        sameCell(composingCell, { col, row })
      );
    },
    [activeCell, composingCell, isInsideEditableRuntime]
  );

  const getCellProps = React.useCallback(
    (row: number, col: number): GridCellDOMProps =>
      buildGridCellDOMProps({
        activeCell,
        blurredWhileComposingRef,
        col,
        composingCell,
        isInsideEditableRuntime,
        row,
        setActiveCell,
        setComposingCell,
      }),
    [activeCell, composingCell, isInsideEditableRuntime, setActiveCell]
  );

  const getRowSpacerProps = React.useCallback(
    (range: GridMissingRange): GridSpacerDOMProps =>
      buildGridRowSpacerDOMProps(boundaryPrefix, range),
    [boundaryPrefix]
  );

  const getColSpacerProps = React.useCallback(
    (range: GridMissingRange): GridSpacerDOMProps =>
      buildGridColSpacerDOMProps(boundaryPrefix, range),
    [boundaryPrefix]
  );

  return React.useMemo(
    () => ({
      activeCell,
      composingCell,
      getCellProps,
      getColSpacerProps,
      getRowSpacerProps,
      isCellEditable,
      map: mapState,
      measureCol,
      measureRow,
      scrollToCell,
      setActiveCell,
      setScrollWindow,
      window: snapshot,
    }),
    [
      activeCell,
      composingCell,
      getCellProps,
      getColSpacerProps,
      getRowSpacerProps,
      isCellEditable,
      mapState,
      measureCol,
      measureRow,
      scrollToCell,
      setActiveCell,
      setScrollWindow,
      snapshot,
    ]
  );
};
