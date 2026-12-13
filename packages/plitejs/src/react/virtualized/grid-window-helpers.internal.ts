import React from 'react';

import { type NodeKey, type Path, PathApi, SelectionApi } from '../..';
import { getEditorRuntimeRoot } from '../../core/editor-runtime';
import type { AnyEditor } from '../../interfaces/editor';
import type {
  GridCellCoord,
  GridCellSpan,
  GridMissingRange,
  GridTrackInput,
  GridWindowMap,
  GridWindowSnapshot,
} from '../../layout/grid-window-map';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import {
  resolveAstCellRangeForLogicalCols,
  resolveAstRowFromLayout,
  resolveGridRowLayout,
  resolveLogicalColForAstCell,
  resolveLogicalRowFromLayout,
} from './grid-window-ast.internal';

export const sameCell = (
  left: GridCellCoord | null | undefined,
  right: GridCellCoord | null | undefined
): boolean =>
  (left == null && right == null) ||
  (left != null &&
    right != null &&
    left.row === right.row &&
    left.col === right.col);

const isPrintableKey = (event: React.KeyboardEvent): boolean =>
  typeof event.key === 'string' &&
  event.key.length === 1 &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.altKey;

export const sameSpans = (
  left: readonly GridCellSpan[] | undefined,
  right: readonly GridCellSpan[] | undefined
): boolean => {
  if (left === right) return true;
  const a = left ?? [];
  const b = right ?? [];

  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].row !== b[i].row ||
      a[i].col !== b[i].col ||
      a[i].rowSpan !== b[i].rowSpan ||
      a[i].colSpan !== b[i].colSpan
    ) {
      return false;
    }
  }

  return true;
};

export const sameTrackInputs = (
  left: readonly GridTrackInput[] | undefined,
  right: readonly GridTrackInput[] | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].key !== right[i].key ||
      left[i].size !== right[i].size ||
      left[i].estimatedSize !== right[i].estimatedSize ||
      left[i].measured !== right[i].measured
    ) {
      return false;
    }
  }

  return true;
};

export const readScrollerOriginOffset = (
  scroller: HTMLElement | null,
  tableEl: HTMLElement | null | undefined
): Readonly<{ left: number; top: number }> => {
  if (!scroller || !tableEl || tableEl === scroller) {
    return { left: 0, top: 0 };
  }
  const tableRect = tableEl.getBoundingClientRect();
  const scrollerRect = scroller.getBoundingClientRect();

  if (
    tableRect.width === 0 &&
    tableRect.height === 0 &&
    tableRect.top === 0 &&
    scrollerRect.top === 0
  ) {
    return { left: 0, top: 0 };
  }

  return {
    left: Math.max(0, tableRect.left - scrollerRect.left + scroller.scrollLeft),
    top: Math.max(0, tableRect.top - scrollerRect.top + scroller.scrollTop),
  };
};

export const extractSelectionCellsForGrid = (
  editor: AnyEditor | null | undefined,
  gridPath: Path | null | undefined,
  spans: readonly GridCellSpan[] | undefined
): GridCellCoord[] => {
  if (!editor || !gridPath || gridPath.length === 0) return [];

  const selection = editor.read((state) => state.selection.value());

  if (!selection) return [];

  const viewRoot = getEditorRuntimeRoot(editor);

  if ((SelectionApi.root(selection) ?? 'main') !== viewRoot) {
    return [];
  }

  const rowLayout = resolveGridRowLayout(editor, gridPath);
  const cells: GridCellCoord[] = [];
  const pushCellPath = (path: Path | undefined) => {
    if (!path || path.length < gridPath.length + 2) return;
    if (!PathApi.isDescendant(path, gridPath)) return;
    const rowAstIndex = path[gridPath.length];
    const cellAstIndex = path[gridPath.length + 1];

    if (typeof rowAstIndex === 'number' && typeof cellAstIndex === 'number') {
      const logicalRow = resolveLogicalRowFromLayout(rowLayout, rowAstIndex);

      if (logicalRow === null) return;

      const col = resolveLogicalColForAstCell(
        editor,
        gridPath,
        rowAstIndex,
        logicalRow,
        cellAstIndex,
        spans
      );

      cells.push({ col, row: logicalRow });
    }
  };

  if (SelectionApi.isGrid(selection)) {
    pushCellPath(selection.anchorCellPath);
    pushCellPath(selection.focusCellPath);
  } else if (SelectionApi.isText(selection)) {
    pushCellPath(selection.anchor.path);
    pushCellPath(selection.focus.path);
  } else if (SelectionApi.isMultiRange(selection)) {
    for (const range of selection.ranges) {
      pushCellPath(range.anchor.path);
      pushCellPath(range.focus.path);
    }
  } else if (SelectionApi.isNode(selection)) {
    for (const path of selection.paths) {
      pushCellPath(path);
    }
  }

  return cells;
};

export const readEditorRowTracks = (
  editor: AnyEditor | null | undefined,
  gridPath: Path | null | undefined,
  rowCount: number | undefined
): readonly GridTrackInput[] | undefined => {
  if (!editor || !gridPath || gridPath.length === 0 || rowCount === undefined) {
    return undefined;
  }

  const layout = resolveGridRowLayout(editor, gridPath);

  return editor.read((state) => {
    const gridNode = layout?.gridNode ?? state.nodes.get(gridPath)?.[0];

    if (
      !gridNode ||
      !('children' in gridNode) ||
      !Array.isArray(gridNode.children)
    ) {
      return undefined;
    }

    if (!layout || layout.schemaAllowsOnlyRows) {
      if (gridNode.children.length !== rowCount) {
        return undefined;
      }

      const tracks = new Array<GridTrackInput>(rowCount);

      for (let r = 0; r < rowCount; r += 1) {
        const key = state.key([...gridPath, r]);

        if (!key) return undefined;
        tracks[r] = { key };
      }

      return tracks;
    }

    const astRows = layout.rowIndexMap?.logicalToAst;

    if (!astRows || astRows.length !== rowCount) {
      return undefined;
    }

    const tracks = new Array<GridTrackInput>(rowCount);

    for (let r = 0; r < rowCount; r += 1) {
      const key = state.key([...gridPath, astRows[r]]);

      if (!key) return undefined;
      tracks[r] = { key };
    }

    return tracks;
  });
};

const getServerPrinting = () => false;

export const useGridPrinting = (
  tableRef: React.RefObject<HTMLElement | null> | undefined,
  rowScroller: HTMLElement | null,
  colScroller: HTMLElement | null
): boolean => {
  const beforePrintRef = React.useRef(false);
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const host = tableRef?.current ?? rowScroller ?? colScroller ?? null;
      const view = host?.ownerDocument.defaultView;

      if (!view) return () => {};
      const mq =
        typeof view.matchMedia === 'function' ? view.matchMedia('print') : null;
      const enter = () => {
        beforePrintRef.current = true;
        onChange();
      };
      const exit = () => {
        beforePrintRef.current = false;
        onChange();
      };

      view.addEventListener('beforeprint', enter);
      view.addEventListener('afterprint', exit);
      mq?.addEventListener?.('change', onChange);

      return () => {
        beforePrintRef.current = false;
        view.removeEventListener('beforeprint', enter);
        view.removeEventListener('afterprint', exit);
        mq?.removeEventListener?.('change', onChange);
      };
    },
    [colScroller, rowScroller, tableRef]
  );
  const getSnapshot = React.useCallback(() => {
    if (beforePrintRef.current) return true;
    const host = tableRef?.current ?? rowScroller ?? colScroller ?? null;
    const view = host?.ownerDocument.defaultView;

    return typeof view?.matchMedia === 'function'
      ? view.matchMedia('print').matches
      : false;
  }, [colScroller, rowScroller, tableRef]);

  return React.useSyncExternalStore(subscribe, getSnapshot, getServerPrinting);
};

export const reconcileGridWindowMap = (
  current: GridWindowMap,
  params: Readonly<{
    colCount: number | undefined;
    colCountChanged: boolean;
    cols: readonly GridTrackInput[] | undefined;
    colsChanged: boolean;
    defaultColChanged: boolean;
    defaultColWidth: number;
    defaultRowChanged: boolean;
    defaultRowHeight: number;
    derivedEditorRowTracks: readonly GridTrackInput[] | undefined;
    editorOrPathChanged: boolean;
    editorRowKeysChanged: boolean;
    gridId: string;
    measuredColKeys: Set<NodeKey>;
    measuredRowKeys: Set<NodeKey>;
    pinnedChanged: boolean;
    pinnedCols: number;
    pinnedRows: number;
    rowCount: number | undefined;
    rowCountChanged: boolean;
    rows: readonly GridTrackInput[] | undefined;
    rowsChanged: boolean;
    spans: readonly GridCellSpan[] | undefined;
    spansChanged: boolean;
  }>
): GridWindowMap => {
  let next = current;

  if (params.defaultRowChanged) {
    next = next.setDefaultRowHeight(params.defaultRowHeight);
  }
  if (params.defaultColChanged) {
    next = next.setDefaultColWidth(params.defaultColWidth);
  }
  if (params.pinnedChanged) {
    next = next.setPinned(params.pinnedRows, params.pinnedCols);
  }
  if (params.spansChanged) {
    next = next.setSpans(params.spans ?? []);
  }

  if (
    params.rowsChanged ||
    params.editorOrPathChanged ||
    params.editorRowKeysChanged ||
    (params.rows === undefined && params.rowCountChanged)
  ) {
    const nextTracks = params.rows ?? params.derivedEditorRowTracks;

    if (nextTracks !== undefined) {
      const prevHeightByKey = new Map<NodeKey, number>();

      for (let r = 0; r < next.rowCount; r += 1) {
        const k = next.rowKeyAt(r);

        if (k && params.measuredRowKeys.has(k)) {
          prevHeightByKey.set(k, next.rowHeightAt(r));
        }
      }
      const preservedRows: GridTrackInput[] = nextTracks.map((t) => {
        if (t.measured || t.size !== undefined) {
          if (t.measured) params.measuredRowKeys.add(t.key);
          return t;
        }
        const prevH = prevHeightByKey.get(t.key);

        return prevH !== undefined ? { ...t, measured: true, size: prevH } : t;
      });

      next = next.spliceRows(0, next.rowCount, preservedRows);
    } else if (params.rowCount !== undefined) {
      const target = Math.max(0, params.rowCount);
      const curCount = next.rowCount;

      if (target < curCount) {
        next = next.spliceRows(target, curCount - target);
      } else if (target > curCount) {
        const firstKey = curCount > 0 ? next.rowKeyAt(0) : null;
        const prefix =
          firstKey && firstKey.includes(':row:')
            ? firstKey.slice(0, firstKey.lastIndexOf(':row:') + 5)
            : `grid:${params.gridId}:row:`;
        const insert: GridTrackInput[] = [];

        for (let r = curCount; r < target; r += 1) {
          insert.push({ key: `${prefix}${r}` as NodeKey });
        }
        next = next.spliceRows(curCount, 0, insert);
      }
    }
  }

  if (
    params.colsChanged ||
    (params.cols === undefined && params.colCountChanged)
  ) {
    if (params.cols !== undefined) {
      const prevWidthByKey = new Map<NodeKey, number>();

      for (let c = 0; c < next.colCount; c += 1) {
        const k = next.colKeyAt(c);

        if (k && params.measuredColKeys.has(k)) {
          prevWidthByKey.set(k, next.colWidthAt(c));
        }
      }
      const preservedCols: GridTrackInput[] = params.cols.map((t) => {
        if (t.measured || t.size !== undefined) {
          if (t.measured) params.measuredColKeys.add(t.key);
          return t;
        }
        const prevW = prevWidthByKey.get(t.key);

        return prevW !== undefined ? { ...t, measured: true, size: prevW } : t;
      });

      next = next.spliceCols(0, next.colCount, preservedCols);
    } else if (params.colCount !== undefined) {
      const target = Math.max(0, params.colCount);
      const curCount = next.colCount;

      if (target < curCount) {
        next = next.spliceCols(target, curCount - target);
      } else if (target > curCount) {
        const firstKey = curCount > 0 ? next.colKeyAt(0) : null;
        const prefix =
          firstKey && firstKey.includes(':col:')
            ? firstKey.slice(0, firstKey.lastIndexOf(':col:') + 5)
            : `grid:${params.gridId}:col:`;
        const insert: GridTrackInput[] = [];

        for (let c = curCount; c < target; c += 1) {
          insert.push({ key: `${prefix}${c}` as NodeKey });
        }
        next = next.spliceCols(curCount, 0, insert);
      }
    }
  }

  return next;
};

export const registerGridCoverageBoundaries = (params: {
  boundaryPrefix: string;
  coverage: EditableDOMRuntime['domCoverage'];
  editableRuntime: EditableDOMRuntime | null;
  editor: AnyEditor | null | undefined;
  gridNodeKey: NodeKey | null;
  gridPath: Path;
  mapState: GridWindowMap;
  scrollToCell: (
    row: number,
    col: number,
    align?: 'auto' | 'center' | 'end' | 'start'
  ) => boolean;
  setPromotedCells: React.Dispatch<
    React.SetStateAction<readonly GridCellCoord[]>
  >;
  snapshot: Pick<
    GridWindowSnapshot,
    'missingColRanges' | 'missingRowRanges' | 'mountedRows'
  >;
  spansRef: React.RefObject<readonly GridCellSpan[] | undefined>;
}): (() => void) => {
  const {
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
  } = params;
  const cleanups: Array<() => void> = [];
  const rowLayout = editor ? resolveGridRowLayout(editor, gridPath) : null;

  for (const range of snapshot.missingRowRanges) {
    const boundaryId = `${boundaryPrefix}:rows:${range.start}-${range.end}`;
    const anchorKey = mapState.rowKeyAt(range.start);
    const focusKey = mapState.rowKeyAt(range.end);
    const startAstRow = editor
      ? (resolveAstRowFromLayout(rowLayout, range.start) ?? range.start)
      : range.start;
    const endAstRow = editor
      ? (resolveAstRowFromLayout(rowLayout, range.end) ?? range.end)
      : range.end;

    cleanups.push(
      coverage.registerBoundary({
        anchor: { type: 'placeholder' },
        boundaryId,
        copyPolicy: 'model',
        coveredPathRanges: [
          {
            anchor: [...gridPath, startAstRow] as Path,
            focus: [...gridPath, endAstRow] as Path,
          },
        ],
        coveredRuntimeRanges:
          anchorKey && focusKey ? [{ anchor: anchorKey, focus: focusKey }] : [],
        ownerNodeKey: gridNodeKey,
        ownerPath: gridPath,
        reason: 'viewport-virtualization',
        selectionPolicy: 'materialize',
        state: 'virtualized',
        version: 1,
      })
    );
  }

  if (snapshot.missingColRanges.length > 0 && snapshot.mountedRows.length > 0) {
    for (const colRange of snapshot.missingColRanges) {
      const boundaryId = `${boundaryPrefix}:cols:${colRange.start}-${colRange.end}`;
      const coveredPathRanges: Array<{ anchor: Path; focus: Path }> = [];

      for (const logicalRow of snapshot.mountedRows) {
        const rowAstIndex = editor
          ? resolveAstRowFromLayout(rowLayout, logicalRow)
          : logicalRow;

        if (rowAstIndex === null) continue;

        const astRange = resolveAstCellRangeForLogicalCols(
          editor,
          gridPath,
          rowAstIndex,
          logicalRow,
          colRange.start,
          colRange.end,
          spansRef.current
        );

        if (astRange) {
          coveredPathRanges.push({
            anchor: [...gridPath, rowAstIndex, astRange.startAstCol] as Path,
            focus: [...gridPath, rowAstIndex, astRange.endAstCol] as Path,
          });
        }
      }

      if (coveredPathRanges.length > 0) {
        cleanups.push(
          coverage.registerBoundary({
            anchor: { type: 'placeholder' },
            boundaryId,
            copyPolicy: 'model',
            coveredPathRanges,
            coveredRuntimeRanges: [],
            ownerNodeKey: gridNodeKey,
            ownerPath: gridPath,
            reason: 'viewport-virtualization',
            selectionPolicy: 'materialize',
            state: 'virtualized',
            version: 1,
          })
        );
      }
    }
  }

  const unsubMaterialize = coverage.registerMaterializeHandler(
    (boundary, _reason, matOptions) => {
      if (!boundary.boundaryId.startsWith(`${boundaryPrefix}:`)) {
        return false;
      }
      const range = matOptions?.range;
      const rawTargetPath =
        matOptions?.rangeRole === 'focus'
          ? (range?.focus.path ?? range?.anchor.path)
          : (range?.anchor.path ?? range?.focus.path);
      const targetPath =
        rawTargetPath && PathApi.isDescendant(rawTargetPath, gridPath)
          ? rawTargetPath
          : undefined;
      const rawRowAstIndex =
        targetPath && targetPath.length > gridPath.length
          ? targetPath[gridPath.length]
          : boundary.coveredPathRanges[0]?.anchor[gridPath.length];
      const rawCol =
        targetPath && targetPath.length > gridPath.length + 1
          ? targetPath[gridPath.length + 1]
          : boundary.coveredPathRanges[0]?.anchor[gridPath.length + 1];

      if (typeof rawRowAstIndex !== 'number') return false;

      const currentRowLayout = editor
        ? resolveGridRowLayout(editor, gridPath)
        : null;
      const logicalRow = editor
        ? resolveLogicalRowFromLayout(currentRowLayout, rawRowAstIndex)
        : rawRowAstIndex;

      if (logicalRow === null) return false;

      const safeCol =
        typeof rawCol === 'number'
          ? editor
            ? resolveLogicalColForAstCell(
                editor,
                gridPath,
                rawRowAstIndex,
                logicalRow,
                rawCol,
                spansRef.current
              )
            : rawCol
          : 0;

      editableRuntime?.claimReactCommit();
      setPromotedCells((prev) =>
        prev.length === 1 &&
        prev[0].row === logicalRow &&
        prev[0].col === safeCol
          ? prev
          : [{ col: safeCol, row: logicalRow }]
      );
      scrollToCell(logicalRow, safeCol, 'center');

      return true;
    }
  );

  return () => {
    unsubMaterialize();
    for (const cleanup of cleanups) cleanup();
  };
};

export const buildGridContainerDOMProps = (
  rowCount: number,
  colCount: number
) => ({
  'aria-colcount': Math.max(0, colCount),
  'aria-rowcount': Math.max(0, rowCount),
  'data-editor-grid-virtualized': 'true' as const,
});

export const buildGridRowDOMProps = (row: number, rowCount: number) =>
  Number.isInteger(row) && row >= 0 && row < rowCount
    ? { 'aria-rowindex': row + 1 }
    : {};

export const buildGridCellDOMProps = (params: {
  activeCell: GridCellCoord | null;
  blurredWhileComposingRef: React.RefObject<boolean>;
  col: number;
  composingCell: GridCellCoord | null;
  isInsideEditableRuntime: boolean;
  map: GridWindowMap;
  row: number;
  setActiveCell: (cell: GridCellCoord | null) => void;
  setComposingCell: React.Dispatch<React.SetStateAction<GridCellCoord | null>>;
}) => {
  const {
    activeCell,
    blurredWhileComposingRef,
    col,
    composingCell,
    isInsideEditableRuntime,
    map,
    row,
    setActiveCell,
    setComposingCell,
  } = params;
  const isFocused = sameCell(activeCell, { col, row });
  const isComposing = sameCell(composingCell, { col, row });
  const isEditingStandalone =
    !isInsideEditableRuntime && (isFocused || isComposing);
  const tabIndex: 0 | -1 =
    isFocused || (activeCell === null && row === 0 && col === 0) ? 0 : -1;
  const validCoords =
    Number.isInteger(row) &&
    Number.isInteger(col) &&
    row >= 0 &&
    row < map.rowCount &&
    col >= 0 &&
    col < map.colCount;
  const cellRect = validCoords ? map.cellRect(row, col) : null;
  const ariaRowIndex = cellRect
    ? cellRect.row + 1
    : validCoords
      ? row + 1
      : undefined;
  const ariaColIndex = cellRect
    ? cellRect.col + 1
    : validCoords
      ? col + 1
      : undefined;
  const ariaRowSpan =
    cellRect && cellRect.rowSpan > 1 ? cellRect.rowSpan : undefined;
  const ariaColSpan =
    cellRect && cellRect.colSpan > 1 ? cellRect.colSpan : undefined;

  return {
    ...(ariaColIndex !== undefined ? { 'aria-colindex': ariaColIndex } : {}),
    ...(ariaColSpan !== undefined ? { 'aria-colspan': ariaColSpan } : {}),
    ...(ariaRowIndex !== undefined ? { 'aria-rowindex': ariaRowIndex } : {}),
    ...(ariaRowSpan !== undefined ? { 'aria-rowspan': ariaRowSpan } : {}),
    ...(!isInsideEditableRuntime
      ? {
          contentEditable: isEditingStandalone,
          suppressContentEditableWarning: true,
        }
      : {}),
    'data-editor-grid-cell': `${row}:${col}`,
    ...(isEditingStandalone
      ? { 'data-editor-grid-cell-editing': 'true' as const }
      : {}),
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return;
      }
      if (isComposing) {
        blurredWhileComposingRef.current = true;
        return;
      }
      if (sameCell(activeCell, { col, row })) {
        setActiveCell(null);
      }
    },
    onCompositionEnd: () => {
      setComposingCell((prev) => (sameCell(prev, { col, row }) ? null : prev));
      if (
        blurredWhileComposingRef.current &&
        sameCell(activeCell, { col, row })
      ) {
        blurredWhileComposingRef.current = false;
        setActiveCell(null);
      }
    },
    onCompositionStart: () => {
      blurredWhileComposingRef.current = false;
      setComposingCell({ col, row });
      if (!sameCell(activeCell, { col, row })) {
        setActiveCell({ col, row });
      }
    },
    onFocus: () => {
      blurredWhileComposingRef.current = false;
      if (!sameCell(activeCell, { col, row })) {
        setActiveCell({ col, row });
      }
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (
        !isInsideEditableRuntime &&
        !isEditingStandalone &&
        (event.key === 'Enter' || event.key === 'F2' || isPrintableKey(event))
      ) {
        setActiveCell({ col, row });
      }
    },
    onPointerDown: () => {
      if (!sameCell(activeCell, { col, row })) {
        setActiveCell({ col, row });
      }
    },
    ...(!isInsideEditableRuntime ? { tabIndex } : {}),
  };
};

export const buildGridRowSpacerDOMProps = (
  boundaryPrefix: string,
  range: GridMissingRange
) => ({
  'aria-hidden': true as const,
  contentEditable: false as const,
  'data-editor-dom-coverage-boundary': `${boundaryPrefix}:rows:${range.start}-${range.end}`,
  'data-editor-dom-coverage-edge': 'owner' as const,
  'data-editor-root-chrome-ignore': 'true' as const,
  'data-editor-viewport-boundary': 'true' as const,
  'data-editor-viewport-spacer': 'true' as const,
  style: {
    height: Math.max(0, range.size),
    margin: 0,
    padding: 0,
    pointerEvents: 'none' as const,
  },
});

export const buildGridColSpacerDOMProps = (
  boundaryPrefix: string,
  range: GridMissingRange
) => ({
  'aria-hidden': true as const,
  contentEditable: false as const,
  'data-editor-dom-coverage-boundary': `${boundaryPrefix}:cols:${range.start}-${range.end}`,
  'data-editor-dom-coverage-edge': 'owner' as const,
  'data-editor-root-chrome-ignore': 'true' as const,
  'data-editor-viewport-boundary': 'true' as const,
  'data-editor-viewport-spacer': 'true' as const,
  style: {
    margin: 0,
    minWidth: Math.max(0, range.size),
    padding: 0,
    pointerEvents: 'none' as const,
    width: Math.max(0, range.size),
  },
});
