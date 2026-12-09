import type { NodeKey } from '../interfaces/editor';
import {
  buildAxisSegments,
  buildSpanIndex,
  collectVisibleSpanningCells,
  computeAxisVisibleRange,
  findSpanContaining,
  resolveEffectivePinned,
} from './grid-window-spans.internal';
import {
  batchSetHeightMapMeasured,
  createHeightMap,
  createUniformHeightMap,
  type HeightMap,
  type HeightMapCoordinateMode,
  type HeightMapEntryInput,
} from './height-map';

/** Zero-based `(row, col)` cell coordinate in a 2D virtualized grid. */
export type GridCellCoord = Readonly<{
  col: number;
  row: number;
}>;

/** Merged-cell span descriptor anchored at top-left `(row, col)`. */
export type GridCellSpan = Readonly<{
  col: number;
  colSpan: number;
  row: number;
  rowSpan: number;
}>;

/** Clipped intersection of a merged cell with the active viewport window. */
export type GridSpanIntersection = Readonly<{
  col: number;
  colSpan: number;
  row: number;
  rowSpan: number;
  visibleColEnd: number;
  visibleColStart: number;
  visibleRowEnd: number;
  visibleRowStart: number;
}>;

/** Track metadata input for an explicit row or column list in `GridWindowMap`. */
export type GridTrackInput = Readonly<{
  estimatedSize?: number | null;
  key: NodeKey;
  measured?: boolean;
  size?: number;
}>;

/** Resolved bounding box of a cell (expanded across its merged span when spanned). */
export type GridCellRect = Readonly<{
  bottom: number;
  col: number;
  colSpan: number;
  height: number;
  left: number;
  measured: boolean;
  right: number;
  row: number;
  rowSpan: number;
  top: number;
  width: number;
}>;

/** Contiguous range of unmounted tracks (`[start..end]`, inclusive) with exact pixel extent. */
export type GridMissingRange = Readonly<{
  end: number;
  offset: number;
  size: number;
  start: number;
}>;

/** Interleaved mounted track or omitted spacer segment along one grid axis. */
export type GridTrackSegment =
  | Readonly<{
      index: number;
      key: NodeKey;
      kind: 'mounted';
      pageBreakPush: number;
      size: number;
      start: number;
    }>
  | Readonly<{
      end: number;
      kind: 'missing';
      offset: number;
      size: number;
      start: number;
    }>;

/** Viewport scroll rectangle, overscan, and retained-cell query for `GridWindowMap.window`. */
export type GridViewportInput = Readonly<{
  colOverscan?: number;
  retainedCells?: readonly GridCellCoord[];
  rowOverscan?: number;
  scrollLeft: number;
  scrollTop: number;
  viewportHeight: number;
  viewportWidth: number;
}>;

/** Computed 2D mounted window, canonical track segments, missing ranges, and clipped span intersections. */
export type GridWindowSnapshot = Readonly<{
  colEnd: number;
  colSegments: readonly GridTrackSegment[];
  colStart: number;
  missingColRanges: readonly GridMissingRange[];
  missingRowRanges: readonly GridMissingRange[];
  mountedCols: readonly number[];
  mountedRows: readonly number[];
  pinnedCols: number;
  pinnedHeight: number;
  pinnedRows: number;
  pinnedWidth: number;
  rowEnd: number;
  rowSegments: readonly GridTrackSegment[];
  rowStart: number;
  spanningCells: readonly GridSpanIntersection[];
  totalCols: number;
  totalHeight: number;
  totalRows: number;
  totalWidth: number;
}>;

/** Construction options for `createGridWindowMap`. */
export type CreateGridWindowMapOptions = Readonly<{
  colCount?: number;
  cols?: readonly GridTrackInput[];
  defaultColWidth?: number;
  defaultRowHeight?: number;
  pinnedCols?: number;
  pinnedRows?: number;
  rowCount?: number;
  rows?: readonly GridTrackInput[];
  spans?: readonly GridCellSpan[];
}>;

/** Per-row page-break push update applied by pagination onto `GridWindowMap`'s row axis. */
export type GridRowPageBreakPush = Readonly<{
  index: number;
  key: NodeKey;
  pageBreakPush: number;
}>;

/**
 * Pure, immutable 2D virtualized grid geometry map composing two `#17` persistent
 * B-tree `HeightMap` axes (`rows` and `cols`) with span-safe pinned headers/columns,
 * bounded span intersections, canonical mounted/missing track segments, and optional
 * paged row-break conservation.
 */
export type GridWindowMap = Readonly<{
  applyRowPageBreakPushes: (
    updates: readonly GridRowPageBreakPush[],
    paged?: boolean
  ) => GridWindowMap;
  cellAtPoint: (x: number, y: number) => GridCellCoord | null;
  cellRect: (row: number, col: number) => GridCellRect | null;
  readonly colCount: number;
  colKeyAt: (col: number) => NodeKey | null;
  colWidthAt: (col: number) => number;
  readonly defaultColWidth: number;
  readonly defaultRowHeight: number;
  readonly pagedRows: boolean;
  readonly pinnedCols: number;
  readonly pinnedRows: number;
  readonly rowCount: number;
  rowHeightAt: (row: number) => number;
  rowKeyAt: (row: number) => NodeKey | null;
  scrollTargetForCell: (
    row: number,
    col: number,
    viewport: Readonly<{
      align?: 'auto' | 'center' | 'end' | 'start';
      scrollLeft: number;
      scrollTop: number;
      viewportHeight: number;
      viewportWidth: number;
    }>
  ) => Readonly<{ scrollLeft: number; scrollTop: number }> | null;
  setColsMeasured: (
    updates: ReadonlyArray<
      Readonly<{ col: number; expectedKey: NodeKey; width: number }>
    >
  ) => GridWindowMap;
  setDefaultColWidth: (width: number) => GridWindowMap;
  setDefaultRowHeight: (height: number) => GridWindowMap;
  setPinned: (pinnedRows: number, pinnedCols: number) => GridWindowMap;
  setRowsMeasured: (
    updates: ReadonlyArray<
      Readonly<{ expectedKey: NodeKey; height: number; row: number }>
    >
  ) => GridWindowMap;
  setSpans: (spans: readonly GridCellSpan[]) => GridWindowMap;
  spliceCols: (
    startIndex: number,
    deleteCount: number,
    insert?: readonly GridTrackInput[]
  ) => GridWindowMap;
  spliceRows: (
    startIndex: number,
    deleteCount: number,
    insert?: readonly GridTrackInput[]
  ) => GridWindowMap;
  readonly totalHeight: number;
  readonly totalWidth: number;
  window: (viewport: GridViewportInput) => GridWindowSnapshot;
}>;

const DEFAULT_ROW_HEIGHT = 36;
const DEFAULT_COL_WIDTH = 120;

const assertPositiveFinite = (value: number, label: string) => {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
};

const assertNonNegativeInteger = (value: number, label: string) => {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a nonnegative integer.`);
  }
};

const toHeightMapEntries = (
  tracks: readonly GridTrackInput[]
): HeightMapEntryInput[] =>
  tracks.map((track) => ({
    ...(track.estimatedSize !== undefined
      ? { estimatedHeight: track.estimatedSize }
      : {}),
    ...(track.size !== undefined ? { height: track.size } : {}),
    key: track.key,
    ...(track.measured !== undefined ? { measured: track.measured } : {}),
  }));

let nextSyntheticGridId = 1;

const buildAxisMap = (
  tracks: readonly GridTrackInput[] | undefined,
  count: number | undefined,
  defaultSize: number,
  label: string
): HeightMap => {
  if (tracks !== undefined && count !== undefined && tracks.length !== count) {
    throw new RangeError(
      `${label} count (${count}) does not match explicit tracks length (${tracks.length}).`
    );
  }
  if (tracks !== undefined) {
    return createHeightMap(toHeightMapEntries(tracks), {
      defaultBlockHeight: defaultSize,
    });
  }

  const resolvedCount = count ?? 0;

  assertNonNegativeInteger(resolvedCount, `${label}Count`);
  const gridId = nextSyntheticGridId;

  nextSyntheticGridId += 1;
  const syntheticKeys = new Array<NodeKey>(resolvedCount);

  for (let i = 0; i < resolvedCount; i += 1) {
    syntheticKeys[i] = `grid:${gridId}:${label}:${i}` as NodeKey;
  }

  return createUniformHeightMap(syntheticKeys, {
    defaultBlockHeight: defaultSize,
  });
};

const createGridWindowMapInstance = (
  rowMap: HeightMap,
  colMap: HeightMap,
  requestedPinnedRows: number,
  requestedPinnedCols: number,
  rawSpans: readonly GridCellSpan[],
  pagedRows: boolean
): GridWindowMap => {
  const rowCount = rowMap.count;
  const colCount = colMap.count;
  const rowMode: HeightMapCoordinateMode = pagedRows ? 'paged' : 'flow';
  const spanIndex = buildSpanIndex(rawSpans, rowCount, colCount);
  const pinnedRows = resolveEffectivePinned(
    requestedPinnedRows,
    rowCount,
    spanIndex.spans,
    'row'
  );
  const pinnedCols = resolveEffectivePinned(
    requestedPinnedCols,
    colCount,
    spanIndex.spans,
    'col'
  );
  const totalHeight = rowMap.totalHeight(rowMode);
  const totalWidth = colMap.totalHeight('flow');
  const pinnedHeight =
    pinnedRows > 0 ? rowMap.rangeSpan(0, pinnedRows - 1, rowMode) : 0;
  const pinnedWidth =
    pinnedCols > 0 ? colMap.rangeSpan(0, pinnedCols - 1, 'flow') : 0;

  const cellRect = (row: number, col: number): GridCellRect | null => {
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      row < 0 ||
      col < 0 ||
      row >= rowCount ||
      col >= colCount
    ) {
      return null;
    }

    const span = findSpanContaining(spanIndex, row, col);
    const originRow = span ? span.row : row;
    const originCol = span ? span.col : col;
    const rowSpan = span ? span.rowSpan : 1;
    const colSpan = span ? span.colSpan : 1;
    const startRowBlock = rowMap.blockAtIndex(originRow);
    const endRowBlock =
      rowSpan === 1
        ? startRowBlock
        : rowMap.blockAtIndex(originRow + rowSpan - 1);
    const startColBlock = colMap.blockAtIndex(originCol);
    const endColBlock =
      colSpan === 1
        ? startColBlock
        : colMap.blockAtIndex(originCol + colSpan - 1);

    if (!startRowBlock || !endRowBlock || !startColBlock || !endColBlock) {
      return null;
    }

    const top = pagedRows ? startRowBlock.top : startRowBlock.naturalTop;
    const bottom = pagedRows ? endRowBlock.bottom : endRowBlock.naturalBottom;
    const left = startColBlock.naturalTop;
    const right = endColBlock.naturalBottom;

    return Object.freeze({
      bottom,
      col: originCol,
      colSpan,
      height: Math.max(0, bottom - top),
      left,
      measured: startRowBlock.measured && startColBlock.measured,
      right,
      row: originRow,
      rowSpan,
      top,
      width: Math.max(0, right - left),
    });
  };

  const cellAtPoint = (x: number, y: number): GridCellCoord | null => {
    if (rowCount === 0 || colCount === 0) return null;
    const rowBlock = rowMap.blockAtY(y, rowMode);
    const colBlock = colMap.blockAtY(x, 'flow');

    if (!rowBlock || !colBlock) return null;

    const span = findSpanContaining(spanIndex, rowBlock.index, colBlock.index);

    return Object.freeze({
      col: span ? span.col : colBlock.index,
      row: span ? span.row : rowBlock.index,
    });
  };

  const scrollTargetForCell: GridWindowMap['scrollTargetForCell'] = (
    row,
    col,
    viewport
  ) => {
    const rect = cellRect(row, col);

    if (!rect) return null;

    const align = viewport.align ?? 'auto';
    const currentTop = Number.isFinite(viewport.scrollTop)
      ? Math.max(0, viewport.scrollTop)
      : 0;
    const currentLeft = Number.isFinite(viewport.scrollLeft)
      ? Math.max(0, viewport.scrollLeft)
      : 0;
    const bodyHeight = Math.max(1, viewport.viewportHeight - pinnedHeight);
    const bodyWidth = Math.max(1, viewport.viewportWidth - pinnedWidth);

    let scrollTop = currentTop;

    if (rect.row >= pinnedRows) {
      const cellRelTop = Math.max(0, rect.top - pinnedHeight);
      const cellRelBottom = Math.max(cellRelTop, rect.bottom - pinnedHeight);

      if (align === 'start') {
        scrollTop = cellRelTop;
      } else if (align === 'end') {
        scrollTop = Math.max(0, cellRelBottom - bodyHeight);
      } else if (align === 'center') {
        scrollTop = Math.max(0, cellRelTop - (bodyHeight - rect.height) / 2);
      } else if (cellRelTop < currentTop) {
        scrollTop = cellRelTop;
      } else if (cellRelBottom > currentTop + bodyHeight) {
        scrollTop = Math.max(0, cellRelBottom - bodyHeight);
      }
    }

    let scrollLeft = currentLeft;

    if (rect.col >= pinnedCols) {
      const cellRelLeft = Math.max(0, rect.left - pinnedWidth);
      const cellRelRight = Math.max(cellRelLeft, rect.right - pinnedWidth);

      if (align === 'start') {
        scrollLeft = cellRelLeft;
      } else if (align === 'end') {
        scrollLeft = Math.max(0, cellRelRight - bodyWidth);
      } else if (align === 'center') {
        scrollLeft = Math.max(0, cellRelLeft - (bodyWidth - rect.width) / 2);
      } else if (cellRelLeft < currentLeft) {
        scrollLeft = cellRelLeft;
      } else if (cellRelRight > currentLeft + bodyWidth) {
        scrollLeft = Math.max(0, cellRelRight - bodyWidth);
      }
    }

    const maxScrollTop = Math.max(0, totalHeight - viewport.viewportHeight);
    const maxScrollLeft = Math.max(0, totalWidth - viewport.viewportWidth);

    return Object.freeze({
      scrollLeft: Math.min(maxScrollLeft, Math.max(0, scrollLeft)),
      scrollTop: Math.min(maxScrollTop, Math.max(0, scrollTop)),
    });
  };

  const computeWindow = (viewport: GridViewportInput): GridWindowSnapshot => {
    const rowRange = computeAxisVisibleRange(
      rowMap,
      pinnedRows,
      viewport.scrollTop,
      viewport.viewportHeight,
      viewport.rowOverscan ?? 2,
      rowMode
    );
    const colRange = computeAxisVisibleRange(
      colMap,
      pinnedCols,
      viewport.scrollLeft,
      viewport.viewportWidth,
      viewport.colOverscan ?? 1,
      'flow'
    );

    const mountedRowSet = new Set<number>();
    const mountedColSet = new Set<number>();

    for (let r = 0; r < pinnedRows; r += 1) mountedRowSet.add(r);
    for (let c = 0; c < pinnedCols; c += 1) mountedColSet.add(c);

    if (rowRange.end >= rowRange.start) {
      for (let r = rowRange.start; r <= rowRange.end; r += 1) {
        mountedRowSet.add(r);
      }
    }
    if (colRange.end >= colRange.start) {
      for (let c = colRange.start; c <= colRange.end; c += 1) {
        mountedColSet.add(c);
      }
    }

    const retainedRowList: number[] = [];
    const retainedColList: number[] = [];

    if (viewport.retainedCells) {
      for (const cell of viewport.retainedCells) {
        if (
          Number.isInteger(cell.row) &&
          Number.isInteger(cell.col) &&
          cell.row >= 0 &&
          cell.row < rowCount &&
          cell.col >= 0 &&
          cell.col < colCount
        ) {
          const span = findSpanContaining(spanIndex, cell.row, cell.col);
          const r = span ? span.row : cell.row;
          const c = span ? span.col : cell.col;

          mountedRowSet.add(r);
          mountedColSet.add(c);
          retainedRowList.push(r);
          retainedColList.push(c);
        }
      }
    }

    // Bounded 1-hop span intersection: report clipped intersections for every
    // merged cell overlapping the mounted viewport, pinned, or retained bands
    // without transitively expanding `[rowStart..rowEnd]` across staircases.
    const spanningCells =
      spanIndex.spans.length > 0 &&
      mountedRowSet.size > 0 &&
      mountedColSet.size > 0
        ? collectVisibleSpanningCells(spanIndex, {
            colRange,
            pinnedCols,
            pinnedRows,
            retainedColList,
            retainedRowList,
            rowRange,
          })
        : Object.freeze([]);

    const mountedRows = Object.freeze(
      Array.from(mountedRowSet).sort((a, b) => a - b)
    );
    const mountedCols = Object.freeze(
      Array.from(mountedColSet).sort((a, b) => a - b)
    );
    const rowSegs = buildAxisSegments(rowMap, mountedRows, rowMode);
    const colSegs = buildAxisSegments(colMap, mountedCols, 'flow');

    return Object.freeze({
      colEnd: colRange.end,
      colSegments: colSegs.segments,
      colStart: colRange.start,
      missingColRanges: colSegs.missingRanges,
      missingRowRanges: rowSegs.missingRanges,
      mountedCols,
      mountedRows,
      pinnedCols,
      pinnedHeight,
      pinnedRows,
      pinnedWidth,
      rowEnd: rowRange.end,
      rowSegments: rowSegs.segments,
      rowStart: rowRange.start,
      spanningCells: Object.freeze(spanningCells),
      totalCols: colCount,
      totalHeight,
      totalRows: rowCount,
      totalWidth,
    });
  };

  const gridMap: GridWindowMap = Object.freeze({
    applyRowPageBreakPushes: (updates, paged = true) => {
      const nextRowMap =
        updates.length > 0 ? rowMap.applyPageBreakPushes(updates) : rowMap;

      if (nextRowMap === rowMap && paged === pagedRows) {
        return gridMap;
      }

      return createGridWindowMapInstance(
        nextRowMap,
        colMap,
        requestedPinnedRows,
        requestedPinnedCols,
        rawSpans,
        paged
      );
    },
    cellAtPoint,
    cellRect,
    colCount,
    colKeyAt: (col) => colMap.blockAtIndex(col)?.key ?? null,
    colWidthAt: (col) =>
      colMap.blockAtIndex(col)?.height ?? colMap.defaultBlockHeight,
    defaultColWidth: colMap.defaultBlockHeight,
    defaultRowHeight: rowMap.defaultBlockHeight,
    pagedRows,
    pinnedCols,
    pinnedRows,
    rowCount,
    rowHeightAt: (row) =>
      rowMap.blockAtIndex(row)?.height ?? rowMap.defaultBlockHeight,
    rowKeyAt: (row) => rowMap.blockAtIndex(row)?.key ?? null,
    scrollTargetForCell,
    setColsMeasured: (updates) => {
      if (updates.length === 0) return gridMap;
      const nextColMap = batchSetHeightMapMeasured(
        colMap,
        updates.map((u) => ({
          height: u.width,
          index: u.col,
          key: u.expectedKey,
        }))
      );

      return nextColMap === colMap
        ? gridMap
        : createGridWindowMapInstance(
            rowMap,
            nextColMap,
            requestedPinnedRows,
            requestedPinnedCols,
            rawSpans,
            pagedRows
          );
    },
    setDefaultColWidth: (width) => {
      assertPositiveFinite(width, 'defaultColWidth');
      const nextColMap = colMap.setDefaultBlockHeight(width);

      return nextColMap === colMap
        ? gridMap
        : createGridWindowMapInstance(
            rowMap,
            nextColMap,
            requestedPinnedRows,
            requestedPinnedCols,
            rawSpans,
            pagedRows
          );
    },
    setDefaultRowHeight: (height) => {
      assertPositiveFinite(height, 'defaultRowHeight');
      const nextRowMap = rowMap.setDefaultBlockHeight(height);

      return nextRowMap === rowMap
        ? gridMap
        : createGridWindowMapInstance(
            nextRowMap,
            colMap,
            requestedPinnedRows,
            requestedPinnedCols,
            rawSpans,
            pagedRows
          );
    },
    setPinned: (nextPinnedRows, nextPinnedCols) => {
      assertNonNegativeInteger(nextPinnedRows, 'pinnedRows');
      assertNonNegativeInteger(nextPinnedCols, 'pinnedCols');
      if (
        nextPinnedRows === requestedPinnedRows &&
        nextPinnedCols === requestedPinnedCols
      ) {
        return gridMap;
      }

      return createGridWindowMapInstance(
        rowMap,
        colMap,
        nextPinnedRows,
        nextPinnedCols,
        rawSpans,
        pagedRows
      );
    },
    setRowsMeasured: (updates) => {
      if (updates.length === 0) return gridMap;
      const nextRowMap = batchSetHeightMapMeasured(
        rowMap,
        updates.map((u) => ({
          height: u.height,
          index: u.row,
          key: u.expectedKey,
        }))
      );

      return nextRowMap === rowMap
        ? gridMap
        : createGridWindowMapInstance(
            nextRowMap,
            colMap,
            requestedPinnedRows,
            requestedPinnedCols,
            rawSpans,
            pagedRows
          );
    },
    setSpans: (nextSpans) =>
      createGridWindowMapInstance(
        rowMap,
        colMap,
        requestedPinnedRows,
        requestedPinnedCols,
        nextSpans,
        pagedRows
      ),
    spliceCols: (startIndex, deleteCount, insert) => {
      const nextColMap = colMap.splice(
        startIndex,
        deleteCount,
        insert ? toHeightMapEntries(insert) : undefined
      );

      return nextColMap === colMap
        ? gridMap
        : createGridWindowMapInstance(
            rowMap,
            nextColMap,
            requestedPinnedRows,
            requestedPinnedCols,
            rawSpans,
            pagedRows
          );
    },
    spliceRows: (startIndex, deleteCount, insert) => {
      const nextRowMap = rowMap.splice(
        startIndex,
        deleteCount,
        insert ? toHeightMapEntries(insert) : undefined
      );

      return nextRowMap === rowMap
        ? gridMap
        : createGridWindowMapInstance(
            nextRowMap,
            colMap,
            requestedPinnedRows,
            requestedPinnedCols,
            rawSpans,
            pagedRows
          );
    },
    totalHeight,
    totalWidth,
    window: computeWindow,
  });

  return gridMap;
};

/**
 * Create a pure-TS 2D `GridWindowMap` extending `#17` `HeightMap` for O(log R + log C)
 * 2D windowing of up to 50,000+ rows x 50+ columns without allocating dense cell arrays.
 */
export const createGridWindowMap = (
  options: CreateGridWindowMapOptions
): GridWindowMap => {
  const defaultRowHeight = options.defaultRowHeight ?? DEFAULT_ROW_HEIGHT;
  const defaultColWidth = options.defaultColWidth ?? DEFAULT_COL_WIDTH;
  const pinnedRows = options.pinnedRows ?? 0;
  const pinnedCols = options.pinnedCols ?? 0;

  assertPositiveFinite(defaultRowHeight, 'defaultRowHeight');
  assertPositiveFinite(defaultColWidth, 'defaultColWidth');
  assertNonNegativeInteger(pinnedRows, 'pinnedRows');
  assertNonNegativeInteger(pinnedCols, 'pinnedCols');

  const rowMap = buildAxisMap(
    options.rows,
    options.rowCount,
    defaultRowHeight,
    'row'
  );
  const colMap = buildAxisMap(
    options.cols,
    options.colCount,
    defaultColWidth,
    'col'
  );

  return createGridWindowMapInstance(
    rowMap,
    colMap,
    pinnedRows,
    pinnedCols,
    options.spans ?? [],
    false
  );
};
