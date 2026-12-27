import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  hasPlugin,
  isElementNode,
  type NodeKey,
  nodeKey,
  selectionGet,
} from '../../../../core';
import { subscribeEditableDomMutations } from '../../../../dom/observer';
import {
  TableMap,
  type TableRowElement,
  tableLockState,
  UNLOCKED_TABLE_LOCK_STATE,
} from '../../../../features/table';
import { isTableGridLocked } from '../../../../features/table/presentation.internal';
import {
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../../../react/primitives';
import {
  findTablePathByKeyOrElement,
  observeTableElementResize,
  readActiveTableSelection,
  readAuthoredViewState,
  resolveDisplayTableColumnWidths,
  resolveTableLocation,
  tableLockStateEqual,
  useIsomorphicLayoutEffect,
  useTableCommitVersion,
} from '../dom-utils';
import type {
  ResolvedTableLocation,
  TableControlsExtendPreview,
  TableControlsOptions,
  TablePageSlice,
  TableSurfaceOptions,
} from '../types';
import { createSurfaceRefs, type TableSurfaceContext } from './context';
import {
  measureTablePageSlicesDom,
  sameTablePageSlicesList,
  TABLE_SURFACE_DEFERRED_CELL_COUNT,
  TABLE_SURFACE_DEFERRED_ROW_COUNT,
} from './geometry';

/** Creates shared state, refs, and selection metadata for a table surface. */
export function useSurfaceState(
  options?: Partial<TableSurfaceOptions>,
  custom?: TableControlsOptions
): TableSurfaceContext {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const controlColumnWidth = options?.controlColumnWidth ?? 0;
  const element = options?.element ?? null;
  const tableNodeKey = options?.tableNodeKey ?? null;
  const tableEl = options?.tableEl ?? null;
  const wrapperEl = options?.wrapperEl ?? null;
  const onBusyChange = options?.onBusyChange;
  const enableSort = options?.enableSort ?? true;
  const initialPointer = options?.initialPointer ?? null;
  const initialHoveredRowKey = options?.initialHoveredRowKey ?? null;

  const [menuOpen, setMenuOpenState] = useState(false);
  const [activeRowIndex, setActiveRowIndex] = useState(0);
  const [activeColIndex, setActiveColIndex] = useState(0);
  const [rowMenuOpen, setRowMenuOpen] = useState(false);
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [hoveredRowKey, setHoveredRowKey] = useState<NodeKey | null>(
    initialHoveredRowKey
  );
  const [extendPreview, setExtendPreview] =
    useState<TableControlsExtendPreview | null>(null);
  const [pageSlices, setPageSlices] = useState<readonly TablePageSlice[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const map = useMemo(
    () => (element ? TableMap.get(element) : null),
    [element]
  );
  const rowCount = map?.height ?? 0;
  const columnCount = map?.width ?? 0;
  const deferColumnResize =
    custom?.deferColumnResize ??
    (rowCount > TABLE_SURFACE_DEFERRED_ROW_COUNT ||
      rowCount * columnCount > TABLE_SURFACE_DEFERRED_CELL_COUNT);

  const {
    authoredPreview,
    gridLocked: tableGridLocked,
    lockState,
    previewMode,
    suggesting,
  } = useEditorSelector(
    (innerEditor) => {
      const viewState = readAuthoredViewState(innerEditor);
      const liveTable =
        (tableNodeKey !== null
          ? findTablePathByKeyOrElement(innerEditor, tableNodeKey, element)?.[0]
          : null) ?? element;
      const nextLockState =
        liveTable && hasPlugin(innerEditor, 'table')
          ? tableLockState(innerEditor, { at: liveTable })
          : UNLOCKED_TABLE_LOCK_STATE;
      return {
        authoredPreview: viewState.authoredPreview,
        gridLocked: isTableGridLocked(liveTable),
        lockState: nextLockState,
        previewMode: viewState.previewMode,
        suggesting: viewState.suggesting,
      };
    },
    {
      dependsOn: [
        'authored',
        'selection',
        'structure',
        'properties',
        'replace',
      ],
      equalityFn: (a, b) =>
        a.authoredPreview === b.authoredPreview &&
        a.gridLocked === b.gridLocked &&
        a.previewMode === b.previewMode &&
        a.suggesting === b.suggesting &&
        tableLockStateEqual(a.lockState, b.lockState),
    }
  );
  const effectiveGridLocked = readOnly || tableGridLocked;

  const baseColSizes = useMemo(() => {
    if (!element || columnCount <= 0) return [] as number[];
    const stored = resolveDisplayTableColumnWidths(
      element,
      editor,
      previewMode
    );
    return Array.from({ length: columnCount }, (_, i) => {
      const w = stored?.[i];
      return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 120;
    });
  }, [columnCount, editor, element, previewMode]);

  const [refs] = useState(() => createSurfaceRefs(tableEl, wrapperEl));

  useIsomorphicLayoutEffect(() => {
    refs.set('table', tableEl);
    refs.set('wrapper', wrapperEl);
  }, [refs, tableEl, wrapperEl]);

  const getTableLocation = useCallback((): ResolvedTableLocation | null => {
    if (!editor) return null;
    return resolveTableLocation(editor, tableNodeKey, element);
  }, [editor, element, tableNodeKey]);

  const setMenuOpen = useCallback(
    (open: boolean) => {
      refs.set('menuOpen', open);
      setMenuOpenState(open);
    },
    [refs]
  );

  const refresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const handleMenuOpen = menuOpen || columnMenuOpen || rowMenuOpen;
  const busy = handleMenuOpen || isResizing;

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  useEffect(
    () => () => {
      onBusyChange?.(false);
      refs.get('clearHeld')?.();
      refs.set('clearHeld', null);
      const timer = refs.get('closeTimer');
      if (timer !== null) {
        clearTimeout(timer);
        refs.set('closeTimer', null);
      }
    },
    [onBusyChange, refs]
  );

  // Paginated table slices observer
  useIsomorphicLayoutEffect(() => {
    if (!tableEl || !wrapperEl) return undefined;
    const tbody = tableEl.tBodies[0];
    if (!tbody) return undefined;
    let frameId: number | null = null;
    const measure = () => {
      const next = measureTablePageSlicesDom(tableEl, wrapperEl);
      if (next === null) {
        if (frameId === null && typeof requestAnimationFrame === 'function') {
          frameId = requestAnimationFrame(() => {
            frameId = null;
            measure();
          });
        }
        return;
      }
      setPageSlices((prev) =>
        sameTablePageSlicesList(prev, next) ? prev : next
      );
    };
    const watchRoot =
      (tableEl.closest('[data-editor="true"]') as HTMLElement | null) ??
      tableEl;
    const stopDomWatch = subscribeEditableDomMutations(watchRoot, (records) => {
      if (
        records.some(
          (r) =>
            r.type === 'childList' &&
            (r.target === tableEl || r.target === tbody)
        )
      ) {
        measure();
      }
    });
    const stopResize = observeTableElementResize([tableEl, wrapperEl], measure);
    measure();
    return () => {
      if (frameId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frameId);
      }
      stopDomWatch();
      stopResize();
    };
  }, [tableEl, wrapperEl]);

  const surfaceSelectionVersion = useTableCommitVersion(editor, [
    'selection',
    'structure',
    'replace',
  ]);
  const {
    hasMultiCellSelection,
    hasMultiRowSelection,
    selectedColumnIndex,
    selectedSingleFullRow,
  } = useMemo(() => {
    void surfaceSelectionVersion;
    if (!editor) {
      return {
        hasMultiCellSelection: false,
        hasMultiRowSelection: false,
        selectedColumnIndex: null as number | null,
        selectedSingleFullRow: -1,
      };
    }
    const sel = selectionGet(editor);
    const tableSel = readActiveTableSelection(editor);
    if (
      !tableSel ||
      (sel?.kind === 'text' && tableSel.cells.length <= 1) ||
      (tableNodeKey !== null &&
        String(tableSel.tableKey) !== String(tableNodeKey))
    ) {
      return {
        hasMultiCellSelection: false,
        hasMultiRowSelection: false,
        selectedColumnIndex: null as number | null,
        selectedSingleFullRow: -1,
      };
    }
    const multiCell = tableSel.cells.length > 1;
    const multiRow =
      tableSel.rectangular &&
      multiCell &&
      tableSel.bounds.maxRow > tableSel.bounds.minRow;
    const singleFullRow =
      tableSel.rectangular &&
      tableSel.bounds.minRow === tableSel.bounds.maxRow &&
      tableSel.bounds.minCol === 0 &&
      columnCount > 0 &&
      tableSel.bounds.maxCol >= columnCount - 1
        ? tableSel.bounds.minRow
        : -1;
    const singleFullCol =
      tableSel.rectangular &&
      tableSel.bounds.minCol === tableSel.bounds.maxCol &&
      tableSel.bounds.minRow === 0 &&
      rowCount > 0 &&
      tableSel.bounds.maxRow >= rowCount - 1
        ? tableSel.bounds.minCol
        : null;
    return {
      hasMultiCellSelection: multiCell,
      hasMultiRowSelection: multiRow,
      selectedColumnIndex: singleFullCol,
      selectedSingleFullRow: singleFullRow,
    };
  }, [columnCount, editor, rowCount, surfaceSelectionVersion, tableNodeKey]);

  const rowsResizable =
    !readOnly && !tableGridLocked && !authoredPreview && rowCount > 0;
  const columnsResizable = rowsResizable && !suggesting && columnCount > 0;

  // Active row key & element resolution (hover, open menu, or full-row selection)
  const selectedRowKey = useMemo(() => {
    if (!editor || !element || selectedSingleFullRow < 0) return null;
    const rowNode = element.children[selectedSingleFullRow];
    return rowNode && isElementNode(rowNode) ? nodeKey(editor, rowNode) : null;
  }, [editor, element, selectedSingleFullRow]);

  const menuOpenRowKey = useMemo(() => {
    if (!rowMenuOpen || !editor || !element) return null;
    const rowNode = element.children[activeRowIndex];
    return rowNode && isElementNode(rowNode) ? nodeKey(editor, rowNode) : null;
  }, [activeRowIndex, editor, element, rowMenuOpen]);

  const activeRowKey = isResizing
    ? null
    : (menuOpenRowKey ?? hoveredRowKey ?? selectedRowKey);

  const activeRowElement = useMemo<TableRowElement | null>(() => {
    if (!activeRowKey || !element || !editor) return null;
    for (const child of element.children) {
      if (
        isElementNode(child) &&
        String(nodeKey(editor, child)) === String(activeRowKey)
      ) {
        return child as TableRowElement;
      }
    }
    return null;
  }, [activeRowKey, editor, element]);

  return {
    activeColIndex,
    activeRowElement,
    activeRowIndex,
    activeRowKey,
    authoredPreview,
    baseColSizes,
    columnCount,
    columnMenuOpen,
    columnsResizable,
    controlColumnWidth,
    custom,
    deferColumnResize,
    editor,
    effectiveGridLocked,
    element,
    enableSort,
    extendPreview,
    getTableLocation,
    handleMenuOpen,
    hasMultiCellSelection,
    hasMultiRowSelection,
    hoveredRowKey,
    initialHoveredRowKey,
    initialPointer,
    isResizing,
    lockState,
    menuOpen,
    pageSlices,
    readOnly,
    refs,
    refresh,
    refreshTick,
    rowCount,
    rowMenuOpen,
    rowsResizable,
    selectedColumnIndex,
    selectedRowKey,
    selectedSingleFullRow,
    setActiveColIndex,
    setActiveRowIndex,
    setColumnMenuOpen,
    setExtendPreview,
    setHoveredRowKey,
    setIsResizing,
    setMenuOpen,
    setRefreshTick,
    setRowMenuOpen,
    suggesting,
    tableEl,
    tableGridLocked,
    wrapperEl,
  };
}
