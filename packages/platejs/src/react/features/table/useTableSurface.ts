import * as React from 'react';

import { ElementApi, type NodeKey, SelectionApi } from '../../../core';
import type {
  TableElement,
  TableLockState,
  TableResize,
  TableRowElement,
  TableSortDirection,
} from '../../../features/table';
import {
  countSafeLeadingHeaderRows,
  tableLockStateEqual,
} from '../../../features/table/lib/internal/lockState';
import { getContentTableRows } from '../../../features/table/lib/internal/measureTableColumnWidths';
import { getOptionalAuthoredRead } from '../../../internal/authored/optionalAuthored.internal';
import { getOptionalLockRead } from '../../../internal/lock/optionalLock.internal';
import { useEditor, useEditorSelector, usePluginStore } from '../../core';
import { TablePlugin } from './TablePlugin';
import {
  isElementRtl,
  isTableAxisLocked,
  syncPassiveTableColumnWidths,
  TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT,
} from './tableViewHelpers.internal';
import type { TableOverlayInitialPointer } from './useTableActiveOverlay';
import {
  type TableControlsAxisAnchor,
  type TableControlsColumnClickEvent,
  type TableControlsResult,
  useTableControls,
} from './useTableControls';

/** Measured vertical segment of a paginated table within its wrapper. */
export type TablePageSlice = Readonly<{
  height: number;
  id: string;
  top: number;
}>;

/** Derived capability snapshot for an open column actions menu. */
export type TableColumnMenuState = Readonly<{
  anchor: TableControlsAxisAnchor | null;
  canClear: boolean;
  canColor: boolean;
  canDelete: boolean;
  canDistribute: boolean;
  canDuplicate: boolean;
  canHeader: boolean;
  canInsertAfter: boolean;
  canInsertBefore: boolean;
  canSort: boolean;
  colIndex: number;
  isHeader: boolean;
  next: boolean;
  previous: boolean;
  rtl: boolean;
}>;

/** Derived capability snapshot for an open row actions menu. */
export type TableRowMenuState = Readonly<{
  canClear: boolean;
  canColor: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  canHeader: boolean;
  canInsert: boolean;
  canPinHeader: boolean;
  isHeader: boolean;
  isHeaderPinned: boolean;
  next: boolean;
  previous: boolean;
  rtl: boolean;
}>;

/** Imperative commands bound to the currently open column actions menu. */
export type TableColumnMenuActions = Readonly<{
  clearContents: () => void;
  deleteColumn: () => void;
  distributeColumns: () => void;
  duplicate: () => void;
  insertAfter: () => void;
  insertBefore: () => void;
  move: (direction: 'next' | 'previous') => void;
  select: () => void;
  setBackground: (color: string | null) => void;
  sort: (direction: TableSortDirection) => void;
  toggleHeader: () => void;
}>;

/** Imperative commands bound to the currently active row handle menu. */
export type TableRowMenuActions = Readonly<{
  clearContents: () => void;
  deleteRow: () => void;
  duplicate: () => void;
  insertAfter: () => void;
  insertBefore: () => void;
  move: (direction: 'next' | 'previous', announce?: string) => void;
  select: () => void;
  setBackground: (color: string | null) => void;
  toggleHeader: () => void;
  toggleRepeatHeader: () => void;
}>;

/** Options for {@link useTableSurface}. */
export type TableSurfaceOptions = Readonly<{
  controlColumnWidth?: number;
  element: TableElement;
  enableSort?: boolean;
  initialHoveredRowKey?: NodeKey | null;
  initialPointer?: TableOverlayInitialPointer | null;
  isTableSelected: boolean;
  onBusyChange?: (busy: boolean) => void;
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

/** Headless view-controller state and commands returned by {@link useTableSurface}. */
export type TableSurfaceResult = Readonly<{
  activeRowElement: TableRowElement | null;
  activeRowKey: NodeKey | null;
  closeColumnMenu: () => void;
  closeRowMenu: () => void;
  columnActions: TableColumnMenuActions;
  columnMenu: TableColumnMenuState | null;
  controls: TableControlsResult;
  forceRowHandleVisible: boolean;
  handleMenuOpen: boolean;
  isResizing: boolean;
  lockState: TableLockState;
  openRowMenu: (target: HTMLElement) => void;
  pageSlices: readonly TablePageSlice[];
  rowActions: TableRowMenuActions;
  rowHandleSlotProps: React.ComponentPropsWithRef<'div'> & {
    'data-table-row-handle-slot': 'true';
  };
  rowMenu: TableRowMenuState | null;
  rowSelected: boolean;
}>;

const sameTablePageSlices = (
  left: readonly TablePageSlice[],
  right: readonly TablePageSlice[]
) =>
  left.length === right.length &&
  left.every(
    (slice, index) =>
      slice.id === right[index].id &&
      Math.abs(slice.top - right[index].top) <= 0.5 &&
      Math.abs(slice.height - right[index].height) <= 0.5
  );

const measureTablePageSlices = (
  table: HTMLTableElement,
  wrapper: HTMLDivElement
): TablePageSlice[] | null => {
  if (table.closest('[data-editor-pagination-measuring="true"]')) return null;

  const sections: HTMLTableSectionElement[] = [];

  if (table.tHead) sections.push(table.tHead);
  for (const tbody of table.tBodies) {
    sections.push(tbody);
  }

  if (sections.length === 0) return [];

  let hasGapRow = false;

  for (const section of sections) {
    for (const node of section.children) {
      if (
        node instanceof HTMLTableRowElement &&
        node.getAttribute('data-editor-page-gap-row') === 'true'
      ) {
        hasGapRow = true;
        break;
      }
    }
    if (hasGapRow) break;
  }

  if (!hasGapRow) return [];

  const wrapperRect = wrapper.getBoundingClientRect();
  const scaleY =
    wrapper.offsetHeight > 0 ? wrapperRect.height / wrapper.offsetHeight : 1;
  const zoom = Number.isFinite(scaleY) && scaleY > 0.05 ? scaleY : 1;
  const slices: TablePageSlice[] = [];
  let currentId: string | null = null;
  let currentTop: number | null = null;
  let currentBottom = 0;

  const flush = () => {
    if (currentTop === null || currentBottom <= currentTop + 0.5) return;
    slices.push({
      height: Math.round((currentBottom - currentTop) * 100) / 100,
      id: currentId ?? `slice-${slices.length}`,
      top: Math.round(currentTop * 100) / 100,
    });
    currentId = null;
    currentTop = null;
    currentBottom = 0;
  };

  for (const section of sections) {
    for (const node of section.children) {
      if (!(node instanceof HTMLTableRowElement)) continue;
      if (node.getAttribute('data-editor-page-gap-row') === 'true') {
        if (node.getBoundingClientRect().height > 0.5) {
          flush();
        }
        continue;
      }
      const rect = node.getBoundingClientRect();

      if (rect.height <= 0) continue;
      const top = Math.max(0, (rect.top - wrapperRect.top) / zoom);
      const bottom = Math.max(top, (rect.bottom - wrapperRect.top) / zoom);
      const nodeKey = node.getAttribute('data-editor-node-key');

      if (currentTop === null) {
        currentId = nodeKey;
        currentTop = top;
        currentBottom = bottom;
      } else {
        if (currentId === null && nodeKey) {
          currentId = nodeKey;
        }
        currentTop = Math.min(currentTop, top);
        currentBottom = Math.max(currentBottom, bottom);
      }
    }
  }

  flush();

  return slices.length > 1 ? slices : [];
};

const observeTablePageSlices = (
  table: HTMLTableElement,
  wrapper: HTMLDivElement,
  onSlices: (next: readonly TablePageSlice[]) => void
): (() => void) => {
  const tbody = table.tBodies[0];

  if (!tbody) return () => {};

  let frameId: number | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let observedGapTargets: Element[] = [];

  const scheduleMeasure = () => {
    if (frameId !== null) return;
    frameId = requestAnimationFrame(() => {
      frameId = null;
      measure();
    });
  };

  const syncResizeTargets = (): boolean => {
    const gapTargets: Element[] = [];

    for (const node of tbody.children) {
      if (
        node instanceof HTMLTableRowElement &&
        (node.getAttribute('data-editor-page-gap-row') === 'true' ||
          node.getAttribute('data-editor-page-header-mirror') === 'true')
      ) {
        gapTargets.push(node);
        if (node.firstElementChild) gapTargets.push(node.firstElementChild);
      }
    }

    if (gapTargets.length === 0) {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
        observedGapTargets = [];
      }
      return false;
    }

    if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(table);
      resizeObserver.observe(wrapper);
    }

    if (!resizeObserver) return true;

    const sameTargets =
      gapTargets.length === observedGapTargets.length &&
      gapTargets.every((target, index) => target === observedGapTargets[index]);

    if (!sameTargets) {
      for (const prev of observedGapTargets) {
        resizeObserver.unobserve(prev);
      }
      for (const target of gapTargets) {
        resizeObserver.observe(target);
      }
      observedGapTargets = gapTargets;
    }

    return true;
  };

  const measure = () => {
    if (!syncResizeTargets()) {
      onSlices([]);
      return;
    }
    const next = measureTablePageSlices(table, wrapper);

    if (next === null) {
      scheduleMeasure();
      return;
    }
    onSlices(next);
  };

  const mutationObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(measure)
      : null;

  mutationObserver?.observe(table, { childList: true });
  mutationObserver?.observe(tbody, { childList: true });
  measure();

  return () => {
    if (frameId !== null) cancelAnimationFrame(frameId);
    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
  };
};

const useTablePageSlices = (
  tableRef: React.RefObject<HTMLTableElement | null>,
  wrapperRef: React.RefObject<HTMLDivElement | null>
): readonly TablePageSlice[] => {
  const [slices, setSlices] = React.useState<readonly TablePageSlice[]>([]);

  React.useLayoutEffect(() => {
    const table = tableRef.current;
    const wrapper = wrapperRef.current;

    if (!table || !wrapper) return undefined;

    return observeTablePageSlices(table, wrapper, (next) => {
      setSlices((prev) => (sameTablePageSlices(prev, next) ? prev : next));
    });
  }, [tableRef, wrapperRef]);

  return slices;
};

/**
 * Headless view-controller for a mounted interactive table surface. Owns
 * `useTableControls` wiring, passive wrapper event bridging, live resize DOM
 * previews, pagination slice tracking, row-handle hover positioning, lock-aware
 * column/row menu derivation, and menu commands.
 */
export function useTableSurface({
  controlColumnWidth = 0,
  element,
  enableSort = true,
  initialHoveredRowKey = null,
  initialPointer = null,
  isTableSelected,
  onBusyChange,
  tableEl,
  tableNodeKey,
  wrapperEl,
}: TableSurfaceOptions): TableSurfaceResult {
  const editor = useEditor();
  const defaultTableWidth = usePluginStore(
    TablePlugin,
    (state) => state.defaultTableWidth
  );
  const resolvedWidths = usePluginStore(
    TablePlugin,
    () => editor.plugin(TablePlugin).api.columnWidths(element),
    {
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every((width, index) => width === right[index]),
    }
  );
  const tableRef = React.useRef<HTMLTableElement | null>(tableEl);
  const wrapperRef = React.useRef<HTMLDivElement | null>(wrapperEl);
  const rowHandleSlotRef = React.useRef<HTMLDivElement | null>(null);
  const resizedRowsRef = React.useRef<Set<HTMLTableRowElement>>(new Set());

  React.useLayoutEffect(() => {
    tableRef.current = tableEl;
    wrapperRef.current = wrapperEl;
  }, [tableEl, wrapperEl]);

  const [hoveredRowKey, setHoveredRowKey] = React.useState<NodeKey | null>(
    initialHoveredRowKey
  );
  const [columnMenu, setColumnMenu] =
    React.useState<TableColumnMenuState | null>(null);
  const [rowMenuState, setRowMenuState] = React.useState<{
    rowKey: NodeKey;
    state: TableRowMenuState;
  } | null>(null);
  const [isResizing, setIsResizing] = React.useState(false);

  const selectedRowKey = useEditorSelector(
    (innerEditor) => {
      if (!isTableSelected) return null;
      const tableApi = innerEditor.plugin(TablePlugin);
      const view = tableApi.read.selection();

      if (
        view?.rectangular &&
        view.tableKey === tableNodeKey &&
        view.cells.length > 0 &&
        view.bounds.minRow === view.bounds.maxRow &&
        view.bounds.minCol === 0 &&
        !(
          innerEditor.read.selection.nodeMode() !== null &&
          innerEditor.read.selection
            .nodes()
            .every(([, path]) => path.length === view.table[1].length)
        )
      ) {
        const tableNode = view.table[0];
        const colCount = tableApi.api.columnWidths(tableNode).length;

        if (colCount > 0 && view.bounds.maxCol === colCount - 1) {
          const rowNode = tableNode.children[view.bounds.minRow];

          return ElementApi.isElement(rowNode)
            ? innerEditor.key(rowNode)
            : null;
        }
      }

      return null;
    },
    { dependsOn: ['selection', 'structure', 'properties', 'authored'] }
  );

  const lockState = useEditorSelector(
    (innerEditor) =>
      innerEditor.plugin(TablePlugin).read.lockState({ at: element }),
    {
      dependsOn: [
        'structure',
        'properties',
        'selection',
        'authored',
        'readOnly',
      ],
      equalityFn: tableLockStateEqual,
    }
  );

  const hasStoredColumnWidths = Boolean(
    element.columnWidths?.some(
      (width) => typeof width === 'number' && width > 0
    )
  );
  const deferColumnResize =
    resolvedWidths.length * (element.children?.length ?? 0) >
    TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT;

  const isAxisLocked = React.useCallback(
    (axis: 'column' | 'row', index: number) =>
      isTableAxisLocked(editor, element, tableNodeKey, axis, index),
    [editor, element, tableNodeKey]
  );

  const handleColumnHandleClick = React.useCallback(
    (event: TableControlsColumnClickEvent) => {
      const authored = getOptionalAuthoredRead(editor);
      const authoredView = authored?.view() ?? null;
      const authoredPreview =
        authoredView !== null && 'preview' in authoredView;
      const suggesting =
        authoredView !== null &&
        'intent' in authoredView &&
        authoredView.intent === 'propose';
      const gridLocked = Boolean(authored?.gridLocked(element));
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

      if (!authoredPreview) {
        editor
          .plugin(TablePlugin)
          .update.select({ at: element, colIndex: event.colIndex });
      }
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
        canSort:
          enableSort &&
          canMutateColumn &&
          tableRead.canSortColumn({ at: element, colIndex: event.colIndex }),
        colIndex: event.colIndex,
        isHeader: headerState === true,
        next: canMove('next'),
        previous: canMove('previous'),
        rtl: event.rtl,
      });
    },
    [editor, element, enableSort, hasStoredColumnWidths, isAxisLocked]
  );

  const applyRowResizeDom = React.useCallback(
    (rowIndex: number, height: number) => {
      const row = getContentTableRows(tableEl)[rowIndex];

      if (row) {
        resizedRowsRef.current.add(row);
        row.style.setProperty('--tableRowMinHeight', `${height}px`);
      }
    },
    [tableEl]
  );

  const restoreCommittedResizeDom = React.useCallback(() => {
    const liveElement = editor.read.nodes.get(tableNodeKey, {
      type: TablePlugin,
    })?.[0];

    if (liveElement) {
      syncPassiveTableColumnWidths(
        tableEl,
        wrapperEl,
        liveElement,
        editor.plugin(TablePlugin).api.columnWidths(liveElement),
        defaultTableWidth
      );
      const rows = getContentTableRows(tableEl);

      for (const row of resizedRowsRef.current) {
        const index = rows.indexOf(row);
        const rowNode = index !== -1 ? liveElement.children[index] : null;
        const committedHeight =
          rowNode && ElementApi.isElement(rowNode)
            ? (rowNode as { height?: unknown }).height
            : undefined;

        if (typeof committedHeight === 'number' && committedHeight > 0) {
          row.style.setProperty('--tableRowMinHeight', `${committedHeight}px`);
        } else {
          row.style.removeProperty('--tableRowMinHeight');
        }
      }
    }
    resizedRowsRef.current.clear();
  }, [defaultTableWidth, editor, tableEl, tableNodeKey, wrapperEl]);

  const handleResize = React.useCallback(
    (resize: TableResize) => {
      if (resize.rowIndex !== undefined) {
        applyRowResizeDom(resize.rowIndex, resize.height);
        return;
      }
      if (!deferColumnResize) {
        syncPassiveTableColumnWidths(
          tableEl,
          wrapperEl,
          element,
          resolvedWidths,
          defaultTableWidth,
          new Map(
            resize.columns.map(({ colIndex, width }) => [colIndex, width])
          )
        );
      }
    },
    [
      applyRowResizeDom,
      defaultTableWidth,
      deferColumnResize,
      element,
      resolvedWidths,
      tableEl,
      wrapperEl,
    ]
  );

  const handleResizeStart = React.useCallback(() => {
    setIsResizing(true);
  }, []);

  const handleResizeEnd = React.useCallback(() => {
    setIsResizing(false);
    restoreCommittedResizeDom();
  }, [restoreCommittedResizeDom]);

  const controls = useTableControls({
    controlColumnWidth,
    deferColumnResize,
    element,
    isAxisLocked,
    onColumnHandleClick: handleColumnHandleClick,
    onResize: handleResize,
    onResizeEnd: handleResizeEnd,
    onResizeStart: handleResizeStart,
    tableRef,
    wrapperRef,
  });

  const menuOpenRowKey = rowMenuState?.rowKey ?? null;
  const handleMenuOpen = columnMenu !== null || menuOpenRowKey !== null;
  const busy = handleMenuOpen || isResizing;

  React.useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  React.useEffect(
    () => () => {
      onBusyChange?.(false);
    },
    [onBusyChange]
  );

  const pageSlices = useTablePageSlices(tableRef, wrapperRef);
  const wrapperPropsRef = React.useRef(controls.wrapperProps);

  React.useLayoutEffect(() => {
    wrapperPropsRef.current = controls.wrapperProps;
  });

  React.useEffect(() => {
    const handlePointerDownCapture = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerDownCapture?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerEnter = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerEnter?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerLeave = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerLeave?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerMove = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerMove?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };
    const handlePointerUp = (event: PointerEvent) => {
      wrapperPropsRef.current.onPointerUp?.(
        event as unknown as React.PointerEvent<HTMLDivElement>
      );
    };

    wrapperEl.addEventListener('pointerdown', handlePointerDownCapture, {
      capture: true,
    });
    wrapperEl.addEventListener('pointerenter', handlePointerEnter);
    wrapperEl.addEventListener('pointerleave', handlePointerLeave);
    wrapperEl.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    wrapperEl.addEventListener('pointerup', handlePointerUp);

    return () => {
      wrapperEl.removeEventListener('pointerdown', handlePointerDownCapture, {
        capture: true,
      });
      wrapperEl.removeEventListener('pointerenter', handlePointerEnter);
      wrapperEl.removeEventListener('pointerleave', handlePointerLeave);
      wrapperEl.removeEventListener('pointermove', handlePointerMove);
      wrapperEl.removeEventListener('pointerup', handlePointerUp);
      wrapperEl.removeAttribute('data-table-hovered');
    };
  }, [wrapperEl]);

  React.useEffect(() => {
    if (!initialPointer || !wrapperEl.contains(initialPointer.target)) return;
    wrapperPropsRef.current.onPointerEnter?.(
      initialPointer as unknown as React.PointerEvent<HTMLDivElement>
    );
    wrapperPropsRef.current.onPointerMove?.(
      initialPointer as unknown as React.PointerEvent<HTMLDivElement>
    );
  }, [initialPointer, wrapperEl]);

  React.useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const { target } = event;

      if (!(target instanceof Element)) return;
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key]'
      );

      if (rowEl && tableEl.contains(rowEl)) {
        const key = rowEl.getAttribute(
          'data-editor-node-key'
        ) as NodeKey | null;

        if (key) {
          setHoveredRowKey((prev) => (prev === key ? prev : key));
        }
        return;
      }
      if (target.closest('[data-table-row-handle-slot="true"]')) {
        return;
      }
      setHoveredRowKey((prev) => (prev === null ? prev : null));
    };

    const handlePointerLeave = () => {
      setHoveredRowKey(null);
    };

    wrapperEl.addEventListener('pointermove', handlePointerMove, {
      passive: true,
    });
    wrapperEl.addEventListener('pointerover', handlePointerMove, {
      passive: true,
    });
    wrapperEl.addEventListener('pointerleave', handlePointerLeave);

    return () => {
      wrapperEl.removeEventListener('pointermove', handlePointerMove);
      wrapperEl.removeEventListener('pointerover', handlePointerMove);
      wrapperEl.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, [tableEl, wrapperEl]);

  const activeRowKey = isResizing
    ? null
    : (menuOpenRowKey ?? hoveredRowKey ?? selectedRowKey);
  const activeRowElement = React.useMemo<TableRowElement | null>(() => {
    if (!activeRowKey) return null;

    for (const child of element.children) {
      if (ElementApi.isElement(child) && editor.key(child) === activeRowKey) {
        return child as TableRowElement;
      }
    }

    return null;
  }, [activeRowKey, editor, element]);

  React.useLayoutEffect(() => {
    const slotEl = rowHandleSlotRef.current;

    if (!slotEl || !activeRowKey || !activeRowElement) return undefined;

    const measure = () => {
      const rows = getContentTableRows(tableEl);
      const rowEl = rows.find(
        (candidate) =>
          candidate.getAttribute('data-editor-node-key') === activeRowKey
      );

      if (!rowEl) {
        slotEl.style.visibility = 'hidden';
        return;
      }
      const wrapperRect = wrapperEl.getBoundingClientRect();
      const rowRect = rowEl.getBoundingClientRect();

      slotEl.style.top = `${rowRect.top - wrapperRect.top + rowRect.height / 2}px`;
      slotEl.style.visibility = '';
    };

    measure();
    const observer = new ResizeObserver(measure);

    observer.observe(tableEl);
    observer.observe(wrapperEl);

    return () => {
      observer.disconnect();
    };
  }, [activeRowElement, activeRowKey, element, tableEl, wrapperEl]);

  const closeColumnMenu = React.useCallback(() => {
    controls.setMenuOpen(false);
    setColumnMenu(null);
  }, [controls]);

  const resolveCurrentColIndex = () => {
    if (!columnMenu) return null;

    return controls.resolveAxisIndex(
      'column',
      columnMenu.anchor,
      columnMenu.colIndex
    );
  };

  const columnSelectionFor = (colIndex: number) => {
    const paths = controls.getColumnCellPaths(colIndex);

    return paths.length > 0
      ? SelectionApi.nodes([paths[0], ...paths.slice(1)], { mode: 'block' })
      : null;
  };

  const columnActions: TableColumnMenuActions = {
    clearContents: () => {
      const colIndex = resolveCurrentColIndex();
      const at = colIndex === null ? null : columnSelectionFor(colIndex);

      if (at) editor.plugin(TablePlugin).update.clearCells({ at });
    },
    deleteColumn: () => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      const at = controls.getColumnDeleteTarget(colIndex);

      if (at) editor.plugin(TablePlugin).update.removeColumn({ at });
    },
    distributeColumns: () => {
      editor
        .plugin(TablePlugin)
        .update.distributeColumns({ at: element, width: null });
    },
    duplicate: () => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      const at = controls.getColumnDeleteTarget(colIndex);

      if (at) editor.plugin(TablePlugin).update.duplicateColumn({ at });
    },
    insertAfter: () => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      const at = controls.getColumnInsertTarget(colIndex, false);

      if (at) editor.plugin(TablePlugin).update.insertColumn({ at });
    },
    insertBefore: () => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      const at = controls.getColumnInsertTarget(colIndex, true);

      if (at) {
        editor.plugin(TablePlugin).update.insertColumn({ at, before: true });
      }
    },
    move: (direction) => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      editor.plugin(TablePlugin).update.moveColumn({
        at: element,
        from: colIndex,
        to: direction,
      });
    },
    select: () => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      editor.plugin(TablePlugin).update.select({ at: element, colIndex });
    },
    setBackground: (color) => {
      const colIndex = resolveCurrentColIndex();
      const at = colIndex === null ? null : columnSelectionFor(colIndex);

      if (at) {
        editor.plugin(TablePlugin).update.setCellBackground({ at, color });
      }
      if (color !== null) {
        closeColumnMenu();
      }
    },
    sort: (direction) => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      editor.plugin(TablePlugin).update.sortColumn({
        at: element,
        colIndex,
        direction,
      });
    },
    toggleHeader: () => {
      const colIndex = resolveCurrentColIndex();

      if (colIndex === null) return;
      editor.plugin(TablePlugin).update.toggleHeader({
        at: element,
        colIndex,
        scope: 'column',
      });
    },
  };

  const openRowMenu = React.useCallback(
    (target: HTMLElement) => {
      if (!activeRowElement || !activeRowKey) return;
      const lock = getOptionalLockRead(editor);
      const locked = Boolean(lock?.containsLocked(activeRowKey));
      const authored = getOptionalAuthoredRead(editor);
      const authoredView = authored?.view() ?? null;
      const authoredPreview =
        authoredView !== null && 'preview' in authoredView;
      const suggesting =
        authoredView !== null &&
        'intent' in authoredView &&
        authoredView.intent === 'propose';
      const parentTable = editor.read.nodes.above({
        at: activeRowElement,
        type: TablePlugin,
      })?.[0];
      const gridLocked = Boolean(
        parentTable && authored?.gridLocked(parentTable)
      );
      const admits = (to: 'next' | 'previous') =>
        !locked &&
        editor.read.transfer.check({ nodes: [activeRowKey], to }).admitted;
      const canMutateRow = !locked && !gridLocked && !authoredPreview;
      const tableRead = editor.plugin(TablePlugin).read;
      const rowIndex = editor.read.nodes.path(activeRowElement)?.at(-1);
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
              (info.row < rowIndex &&
                info.row + info.rowSpan - 1 >= rowIndex) ||
              (info.row === rowIndex && info.rowSpan > 1)
            ) {
              hasCrossingRowSpan = true;
            }
          }
        }
      }
      const headerState = tableRead.header({
        at: activeRowElement,
        scope: 'row',
      });
      const safeLeadingHeaderCount = parentTable
        ? countSafeLeadingHeaderRows(parentTable.children)
        : 0;
      const isLeadingHeader =
        parentTable !== undefined &&
        rowIndex !== undefined &&
        rowIndex < safeLeadingHeaderCount &&
        safeLeadingHeaderCount < parentTable.children.length;

      if (!authoredPreview) {
        editor
          .plugin(TablePlugin)
          .update.select({ at: activeRowElement, scope: 'row' });
      }
      setRowMenuState({
        rowKey: activeRowKey,
        state: {
          canClear: !locked && !authoredPreview,
          canColor: canMutateRow,
          canDelete: canMutateRow,
          canDuplicate:
            canMutateRow && !hasCrossingRowSpan && !(suggesting && hasSpans),
          canHeader: canMutateRow && headerState !== null,
          canInsert: canMutateRow,
          canPinHeader: canMutateRow && isLeadingHeader,
          isHeader: headerState === true,
          isHeaderPinned: parentTable?.stickyHeader === true,
          next: admits('next'),
          previous: admits('previous'),
          rtl: isElementRtl(target),
        },
      });
    },
    [activeRowElement, activeRowKey, editor]
  );

  const closeRowMenu = React.useCallback(() => {
    setRowMenuState(null);
  }, []);

  const rowMenu =
    rowMenuState && rowMenuState.rowKey === activeRowKey
      ? rowMenuState.state
      : null;

  const rowActions: TableRowMenuActions = {
    clearContents: () => {
      if (!activeRowElement) return;
      editor.plugin(TablePlugin).update.clearCells({ at: activeRowElement });
    },
    deleteRow: () => {
      if (!activeRowElement) return;
      editor.plugin(TablePlugin).update.removeRow({ at: activeRowElement });
    },
    duplicate: () => {
      if (!activeRowElement) return;
      editor.plugin(TablePlugin).update.duplicateRow({ at: activeRowElement });
    },
    insertAfter: () => {
      if (!activeRowElement) return;
      editor.plugin(TablePlugin).update.insertRow({ at: activeRowElement });
    },
    insertBefore: () => {
      if (!activeRowElement) return;
      editor
        .plugin(TablePlugin)
        .update.insertRow({ at: activeRowElement, before: true });
    },
    move: (direction, announce) => {
      if (!activeRowKey) return;
      editor.api.transfer.move({
        announce,
        nodes: [activeRowKey],
        to: direction,
      });
    },
    select: () => {
      if (!activeRowElement) return;
      editor
        .plugin(TablePlugin)
        .update.select({ at: activeRowElement, scope: 'row' });
    },
    setBackground: (color) => {
      if (!activeRowElement) return;
      editor
        .plugin(TablePlugin)
        .update.setCellBackground({ at: activeRowElement, color });
      if (color !== null) {
        setRowMenuState(null);
      }
    },
    toggleHeader: () => {
      if (!activeRowElement) return;
      editor
        .plugin(TablePlugin)
        .update.toggleHeader({ at: activeRowElement, scope: 'row' });
    },
    toggleRepeatHeader: () => {
      if (!activeRowElement || !rowMenu) return;
      editor.plugin(TablePlugin).update.setStyle({
        at: activeRowElement,
        stickyHeader: !rowMenu.isHeaderPinned,
      });
    },
  };

  const setRowHandleSlotNode = React.useCallback(
    (node: HTMLDivElement | null) => {
      rowHandleSlotRef.current = node;
    },
    []
  );

  return {
    activeRowElement,
    activeRowKey,
    closeColumnMenu,
    closeRowMenu,
    columnActions,
    columnMenu,
    controls,
    forceRowHandleVisible:
      activeRowKey !== null && hoveredRowKey === activeRowKey,
    handleMenuOpen,
    isResizing,
    lockState,
    openRowMenu,
    pageSlices,
    rowActions,
    rowHandleSlotProps: {
      'data-table-row-handle-slot': 'true',
      ref: setRowHandleSlotNode,
    },
    rowMenu,
    rowSelected: activeRowKey !== null && selectedRowKey === activeRowKey,
  };
}
