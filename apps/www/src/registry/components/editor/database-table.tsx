'use client';

import {
  CheckIcon,
  CopyIcon,
  MinusIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import {
  type Cell,
  clampColumnWidth,
  clearWrites,
  columnWidth,
  copyCells,
  createDatabaseKey,
  type DatabaseEdit,
  type DatabaseRow,
  type DatabaseRowGroup,
  type DatabaseSnapshot,
  type DatabaseView,
  defaultRowValuesForFilters,
  fillWrites,
  type GridCell,
  type GridRange,
  type GridShape,
  type GroupableProperty,
  gridCommand,
  groupRowsByProperty,
  isReadOnlyPropertyType,
  moveVisiblePropertyIndex,
  pastePlan,
  rangeBounds,
  readCell,
  readPaste,
  repairCell,
  repairRange,
  startCell,
  type ValueProperty,
  type ViewConfigPatch,
  visibleProperties,
} from 'platejs/database';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type GridCellCoord,
  type GridCellDOMProps,
  type GridTrackInput,
  useGridWindow,
} from 'platejs/virtualized';
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

import { cn } from '@/lib/utils';
import { resolveOverlayPortalContainer } from '@/registry/components/editor/toolbar-overlay';
import { observeResize } from '@/registry/lib/resize-observer';

import { canAutofill, useDatabaseAutofill } from './database-autofill';
import {
  canEditAsText,
  CommitInput,
  type EditEnd,
  isTyping,
  OptionTag,
} from './database-cell';
import {
  AddPropertyMenu,
  SelectCell,
  selectedOptions,
} from './database-pickers';
import {
  CalculationCell,
  cellClassName,
  type Editing,
  focusRing,
  type GridCellAriaProps,
  GUTTER_WIDTH,
  MAX_BULK_ARCHIVE,
  MAX_BULK_DUPLICATE,
  PropertyHeader,
  STICKY_SCROLLED_EDGE,
  TableRow,
  TITLE_LEFT,
} from './database-table-parts';
import {
  type AddRow,
  GroupHeader,
  MOBILE_BLEED_CLASS,
  NewRowButton,
  useCollapsedGroups,
  useEditorEdgeBleed,
  useHorizontalScrollFade,
} from './database-views';

export {
  AddPropertyMenu,
  CommitInput,
  isTyping,
  OptionTag,
  SelectCell,
  selectedOptions,
};

const copyData = (data: Record<string, string>) => {
  const allow = (event: Event) => event.preventDefault();
  const write = (event: globalThis.ClipboardEvent) => {
    for (const [type, value] of Object.entries(data)) {
      event.clipboardData?.setData(type, value);
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  document.addEventListener('beforecopy', allow, { capture: true });
  document.addEventListener('copy', write, { capture: true });
  try {
    // oxlint-disable-next-line typescript/no-deprecated -- Custom clipboard MIME types require the synchronous copy event path.
    return document.execCommand('copy');
  } finally {
    document.removeEventListener('beforecopy', allow, { capture: true });
    document.removeEventListener('copy', write, { capture: true });
  }
};

type CursorMemory = {
  read: () => GridCell | null;
  write: (cell: GridCell) => void;
};

const DEFAULT_ROW_HEIGHT = 37;
const DEFAULT_COL_WIDTH = 160;
const DESKTOP_GUTTER_PX = 60;
const COMPACT_GUTTER_PX = 32;
const MOBILE_BREAKPOINT_PX = 640;
const MOBILE_TITLE_MAX_WIDTH = 232;
const MOBILE_COL_MAX_WIDTH = 148;
const ROW_OVERSCAN = 4;
const COL_OVERSCAN = 2;
const HEADER_ROW_KEY = '__database_header__' as GridTrackInput['key'];

const findHorizontalClipLeft = (element: HTMLElement): number => {
  let clipLeft = 0;
  let ancestor = element.parentElement;

  while (ancestor && ancestor !== document.documentElement) {
    const { overflowX } = getComputedStyle(ancestor);

    if (overflowX !== 'visible') {
      const rect = ancestor.getBoundingClientRect();

      clipLeft = Math.max(clipLeft, rect.left + ancestor.clientLeft);
    }

    ancestor = ancestor.parentElement;
  }

  return clipLeft;
};

const toTrackKey = (id: string): GridTrackInput['key'] => id;

const pickGridCellAriaProps = (props: GridCellDOMProps): GridCellAriaProps => ({
  ...(props['aria-colindex'] !== undefined
    ? { 'aria-colindex': props['aria-colindex'] }
    : {}),
  ...(props['aria-colspan'] !== undefined
    ? { 'aria-colspan': props['aria-colspan'] }
    : {}),
  ...(props['aria-rowindex'] !== undefined
    ? { 'aria-rowindex': props['aria-rowindex'] }
    : {}),
  ...(props['aria-rowspan'] !== undefined
    ? { 'aria-rowspan': props['aria-rowspan'] }
    : {}),
  'data-editor-grid-cell': props['data-editor-grid-cell'],
});

const findCellElement = (table: HTMLTableElement | null, cell: GridCell) =>
  table?.querySelector<HTMLElement>(
    `[data-row="${CSS.escape(cell.rowId ?? '')}"][data-column="${CSS.escape(
      cell.columnId
    )}"]`
  ) ?? null;

const focusCell = (
  table: HTMLTableElement | null,
  cell: GridCell,
  preventScroll = false
) => {
  const element = findCellElement(table, cell);

  if (element) {
    element.focus(preventScroll ? { preventScroll: true } : undefined);
  } else {
    const database = table?.closest('[data-database-boundary]');
    const fallback =
      database?.querySelector<HTMLElement>('[data-database-add]') ??
      database?.querySelector<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
      );
    fallback?.focus();
  }
};

type Property = DatabaseSnapshot['properties'][number];

const readCellElement = (element: HTMLElement): GridCell => ({
  columnId: element.dataset.column ?? '',
  rowId: element.dataset.row || null,
});

const END_KEYS = {
  down: { key: 'ArrowDown', shiftKey: false },
  left: { key: 'Tab', shiftKey: true },
  right: { key: 'Tab', shiftKey: false },
};

const MAX_ROW_DRAG_PREVIEW_HEIGHT = 96;

function attachRowDragPreview(
  event: DragEvent<HTMLButtonElement>,
  tr: HTMLTableRowElement | null,
  row: DatabaseRow,
  scrollEl: HTMLDivElement | null
) {
  const { dataTransfer } = event;
  const doc = event.currentTarget.ownerDocument;
  const host = resolveOverlayPortalContainer(scrollEl ?? tr) ?? doc?.body;

  if (!doc || !host || typeof dataTransfer?.setDragImage !== 'function') return;

  const preview = doc.createElement('div');

  preview.inert = true;
  preview.setAttribute('aria-hidden', 'true');
  preview.setAttribute('data-database-row-drag-preview', '');
  preview.style.cssText =
    'position:fixed;top:-10000px;left:-10000px;pointer-events:none;';

  const cells = tr
    ? [...tr.querySelectorAll<HTMLTableCellElement>('td[data-column]')]
    : [];
  const offsetX = 16;
  let offsetY = 16;

  if (cells.length > 0 && tr) {
    const widths = cells.map((cell) => cell.getBoundingClientRect().width);
    const totalWidth = widths.reduce((sum, width) => sum + width, 0);
    const gutterWidth =
      tr.firstElementChild && !tr.firstElementChild.hasAttribute('data-column')
        ? tr.firstElementChild.getBoundingClientRect().width
        : 0;
    const viewportWidth =
      scrollEl && scrollEl.clientWidth > 0
        ? Math.max(200, scrollEl.clientWidth - gutterWidth)
        : 0;
    const previewWidth =
      totalWidth > 0
        ? viewportWidth > 0
          ? Math.min(Math.ceil(totalWidth) + 2, viewportWidth)
          : Math.ceil(totalWidth) + 2
        : 0;

    preview.className =
      'overflow-hidden rounded-md border border-border bg-background text-sm text-foreground shadow-md';
    preview.style.maxHeight = `${MAX_ROW_DRAG_PREVIEW_HEIGHT}px`;
    if (previewWidth > 0) {
      preview.style.width = `${previewWidth}px`;
    }

    const table = doc.createElement('table');
    const tbody = doc.createElement('tbody');
    const previewRow = doc.createElement('tr');

    table.className = 'table-fixed border-separate border-spacing-0 text-sm';
    if (totalWidth > 0) {
      table.style.width = `${Math.ceil(totalWidth)}px`;
    }

    cells.forEach((cell, index) => {
      const clone = cell.cloneNode(true) as HTMLTableCellElement;
      const width = widths[index] ?? 0;

      clone.className = cn(
        cellClassName,
        'border-b-0 bg-background',
        index === cells.length - 1 && 'border-r-0'
      );
      clone.removeAttribute('aria-selected');
      clone.removeAttribute('id');
      clone.removeAttribute('tabindex');
      clone.style.position = 'static';
      clone.style.left = '';
      clone.style.zIndex = '';
      clone.style.boxShadow = 'none';
      if (width > 0) {
        clone.style.width = `${width}px`;
        clone.style.minWidth = `${width}px`;
        clone.style.maxWidth = `${width}px`;
      }

      for (const el of clone.querySelectorAll('[data-row-open]')) {
        el.remove();
      }
      for (const el of clone.querySelectorAll('[id]')) {
        el.removeAttribute('id');
      }

      previewRow.append(clone);
    });

    tbody.append(previewRow);
    table.append(tbody);
    preview.append(table);

    const trRect = tr.getBoundingClientRect();
    const rowHeight =
      trRect.height > 0
        ? Math.min(trRect.height, MAX_ROW_DRAG_PREVIEW_HEIGHT)
        : DEFAULT_ROW_HEIGHT;

    offsetY =
      trRect.height > 0 && event.clientY > 0
        ? Math.max(
            0,
            Math.min(
              Math.round(rowHeight),
              Math.round(event.clientY - trRect.top)
            )
          )
        : Math.round(rowHeight / 2);
  } else {
    preview.className =
      'inline-flex max-w-[260px] items-center gap-2 rounded-md border border-border bg-popover px-3 py-1.5 text-sm font-medium text-popover-foreground shadow-md';

    if (row.icon) {
      const icon = doc.createElement('span');

      icon.className = 'shrink-0 leading-none';
      icon.textContent = row.icon;
      preview.append(icon);
    }

    const title = doc.createElement('span');

    title.className = 'min-w-0 truncate';
    title.textContent = row.title || 'Untitled';
    preview.append(title);
  }

  host.append(preview);
  dataTransfer.setDragImage(preview, offsetX, offsetY);

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => preview.remove());
  } else {
    preview.remove();
  }
}

export function DatabaseTable({
  autoUpdating,
  database,
  edit,
  groupBy = null,
  hasActiveQuery,
  memory,
  onAddRow,
  onClearQuery,
  onFilterProperty,
  onPatchConfig,
  onPinRows,
  onSortProperty,
  openPage,
  pendingNewRowId,
  rows: viewRows,
  view,
}: {
  database: DatabaseSnapshot;
  edit: DatabaseEdit | null;
  hasActiveQuery: boolean;
  memory: CursorMemory;
  groupBy?: GroupableProperty | null;
  onAddRow?: AddRow;
  onClearQuery: () => void;
  onFilterProperty?: (property: Property) => void;
  onPatchConfig: (patch: ViewConfigPatch) => void;
  onPinRows: (rowIds: readonly string[]) => void;
  onSortProperty?: (propertyId: string, direction: 'asc' | 'desc') => void;
  openPage: (pageId: string) => void;
  pendingNewRowId?: string | null;
  rows: readonly DatabaseRow[];
  view: DatabaseView;
  autoUpdating?: Readonly<Record<string, readonly string[]>>;
}) {
  const [newRowId, setNewRowId] = useState<string | null>(null);
  const [handledNewRowId, setHandledNewRowId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [dragWidths, setDragWidths] = useState<Record<string, number>>({});
  const [dragColId, setDragColId] = useState<string | null>(null);
  const [overColId, setOverColId] = useState<string | null>(null);
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const [dragRowId, setDragRowId] = useState<string | null>(null);
  const dragRowIdRef = useRef<string | null>(null);
  const [overRow, setOverRow] = useState<{
    id: string;
    position: 'above' | 'below';
  } | null>(null);
  const overRowRef = useRef<{
    id: string;
    position: 'above' | 'below';
  } | null>(null);
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(
    () => new Set()
  );
  const selectionAnchorIdRef = useRef<string | null>(null);
  const shiftSelectRef = useRef(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => resizeCleanupRef.current?.(), []);
  const autofill = useDatabaseAutofill(database, edit, autoUpdating);
  const { isCollapsed, toggle: toggleGroup } = useCollapsedGroups();
  const groups = groupBy ? groupRowsByProperty(viewRows, groupBy) : null;
  const rows = groups
    ? groups.flatMap((group) => (isCollapsed(group) ? [] : group.rows))
    : viewRows;
  const canReorderRows =
    edit !== null &&
    view.config.sorts.length === 0 &&
    !hasActiveQuery &&
    groups === null;
  const visibleRowIdSet = new Set(rows.map((row) => row.id));
  const activeSelectedIds = [...selectedRowIds].filter((id) =>
    visibleRowIdSet.has(id)
  );
  if (activeSelectedIds.length !== selectedRowIds.size) {
    setSelectedRowIds(new Set(activeSelectedIds));
  }
  const activeSelectedSet = new Set(activeSelectedIds);
  const hasRowSelection = activeSelectedIds.length > 0;
  const allRowsSelected =
    rows.length > 0 && activeSelectedIds.length === rows.length;
  const someRowsSelected =
    activeSelectedIds.length > 0 && activeSelectedIds.length < rows.length;

  const clearRowSelection = () => {
    setSelectedRowIds(new Set());
    selectionAnchorIdRef.current = null;
  };

  const toggleRowSelection = (rowId: string, checked: boolean) => {
    const anchorId = selectionAnchorIdRef.current;
    const useRange = shiftSelectRef.current && anchorId !== null;
    shiftSelectRef.current = false;

    if (useRange && anchorId) {
      const anchorIndex = rows.findIndex((row) => row.id === anchorId);
      const targetIndex = rows.findIndex((row) => row.id === rowId);

      if (anchorIndex !== -1 && targetIndex !== -1) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);

        setSelectedRowIds((current) => {
          const next = new Set(
            [...current].filter((id) => visibleRowIdSet.has(id))
          );

          for (let i = start; i <= end; i += 1) {
            if (checked) next.add(rows[i].id);
            else next.delete(rows[i].id);
          }

          return next;
        });

        return;
      }
    }

    selectionAnchorIdRef.current = rowId;
    setSelectedRowIds((current) => {
      const next = new Set(
        [...current].filter((id) => visibleRowIdSet.has(id))
      );

      if (checked) next.add(rowId);
      else next.delete(rowId);

      return next;
    });
  };
  const tableHostRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const edgeBleed = useEditorEdgeBleed(tableHostRef);
  const focusCursor = useRef(false);
  const lastGridFocus = useRef(false);
  const lastScrolledEditRef = useRef<string | null>(null);
  const [isNarrowViewport, setIsNarrowViewport] = useState(
    () =>
      typeof window !== 'undefined' && window.innerWidth < MOBILE_BREAKPOINT_PX
  );
  const [desktopGutter, setDesktopGutter] = useState<{
    bleed: number;
    gutter: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const update = () => {
      setIsNarrowViewport(window.innerWidth < MOBILE_BREAKPOINT_PX);

      const wrapper = wrapperRef.current;

      if (!wrapper || !edit) {
        setDesktopGutter(null);

        return;
      }

      const rect = wrapper.getBoundingClientRect();

      if (rect.width === 0) return;

      const availableLeft = Math.max(
        0,
        Math.floor(rect.left - findHorizontalClipLeft(wrapper))
      );
      const bleed = Math.min(DESKTOP_GUTTER_PX, availableLeft);
      const gutter = Math.max(COMPACT_GUTTER_PX, bleed);

      setDesktopGutter((current) =>
        current?.bleed === bleed && current.gutter === gutter
          ? current
          : { bleed, gutter }
      );
    };

    update();

    const stopObserving = observeResize(wrapperRef.current, update);
    window.addEventListener('resize', update, { passive: true });

    return () => {
      stopObserving();
      window.removeEventListener('resize', update);
    };
  }, [edit]);

  const compactGutter =
    desktopGutter !== null && desktopGutter.gutter < DESKTOP_GUTTER_PX;
  const visProperties = visibleProperties(database.properties, view);
  const [title] = visProperties;
  const resolvedColumnWidth = (property: Property) => {
    const dragged = dragWidths[property.id];

    if (dragged !== undefined) return dragged;

    const base = columnWidth(property.id, view);

    if (!isNarrowViewport) return base;

    return Math.min(
      base,
      property.type === 'title' ? MOBILE_TITLE_MAX_WIDTH : MOBILE_COL_MAX_WIDTH
    );
  };
  const totalColsWidth =
    visProperties.reduce(
      (sum, property) => sum + resolvedColumnWidth(property),
      0
    ) + (edit ? 40 : 0);

  const {
    attach: attachScrollElement,
    canScrollLeft,
    canScrollRight,
    clientWidth: scrollClientWidth,
    scrollElement,
    scrollRef: tableScrollRef,
  } = useHorizontalScrollFade<HTMLDivElement>(
    `${totalColsWidth}:${edgeBleed.left}:${edgeBleed.right}`
  );

  const effectiveScrollWidth =
    scrollClientWidth ||
    (typeof window !== 'undefined' ? window.innerWidth : 1024);
  const pinLeftCols = !isNarrowViewport && effectiveScrollWidth >= 480;
  const isScrolledLeft = pinLeftCols && canScrollLeft;
  const prevColCountRef = useRef(visProperties.length);
  const addScrollLeftRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const added = visProperties.length > prevColCountRef.current;
    prevColCountRef.current = visProperties.length;

    const scroller = tableScrollRef.current;

    if (!added || addScrollLeftRef.current === null || !scroller) return;

    const targetScrollLeft = addScrollLeftRef.current;
    addScrollLeftRef.current = null;
    if (scroller.scrollLeft !== targetScrollLeft) {
      scroller.scrollLeft = targetScrollLeft;
    }
  }, [tableScrollRef, visProperties.length]);

  const table = {
    properties: visProperties,
    rows,
  };
  const shape: GridShape = {
    columns: visProperties.map((property) => ({
      id: property.id,
      toggles: property.type === 'checkbox',
    })),
    editable: edit !== null,
    limit: rows.length,
    rowIds: rows.map((row) => row.id),
  };
  const signature = [
    ...shape.columns.map((column) => column.id),
    '',
    ...shape.rowIds,
  ].join('\n');
  const [grid, setGrid] = useState(() => ({
    cell: startCell(shape, memory.read()),
    range: null as GridRange | null,
    shape,
    signature,
    repaired: false,
  }));

  const pendingAdded =
    pendingNewRowId != null &&
    pendingNewRowId !== handledNewRowId &&
    shape.rowIds.includes(pendingNewRowId);

  if (pendingAdded) {
    const cell = { columnId: title.id, rowId: pendingNewRowId };

    setHandledNewRowId(pendingNewRowId);
    setGrid({
      cell,
      range: null,
      repaired: false,
      shape,
      signature,
    });
    setEditing({ anchor: null, cell, text: null });
  } else if (grid.signature !== signature) {
    const added = newRowId !== null && shape.rowIds.includes(newRowId);
    const repaired = repairCell(
      grid.shape,
      shape,
      added ? { columnId: title.id, rowId: newRowId } : grid.cell
    );
    const cell = repaired.cell ?? startCell(shape, null);

    setGrid({
      cell,
      range: added ? null : repairRange(grid.shape, shape, grid.range),
      shape,
      signature,
      repaired:
        !added &&
        (cell.rowId !== grid.cell.rowId ||
          cell.columnId !== grid.cell.columnId),
    });
    if (added) {
      setNewRowId(null);
      setEditing({ anchor: null, cell, text: null });
    } else if (
      editing &&
      !(
        shape.rowIds.includes(editing.cell.rowId ?? '') &&
        shape.columns.some((column) => column.id === editing.cell.columnId)
      )
    ) {
      setEditing(null);
    }
  }

  if (!edit && editing) setEditing(null);

  const cursor = grid.cell;

  type DatabaseGridRow =
    | { key: GridTrackInput['key']; kind: 'header' }
    | { group: DatabaseRowGroup; key: GridTrackInput['key']; kind: 'group' }
    | {
        dataRowIndex: number;
        key: GridTrackInput['key'];
        kind: 'row';
        row: DatabaseRow;
      };

  const gridRows: DatabaseGridRow[] = [{ key: HEADER_ROW_KEY, kind: 'header' }];
  const rowTrackIndexById = new Map<string, number>();

  if (groups) {
    let dataRowIndex = 0;

    for (const group of groups) {
      gridRows.push({
        group,
        key: toTrackKey(`group:${group.key ?? '\u0000none'}`),
        kind: 'group',
      });
      if (!isCollapsed(group)) {
        for (const row of group.rows) {
          rowTrackIndexById.set(row.id, gridRows.length);
          gridRows.push({
            dataRowIndex,
            key: toTrackKey(`row:${row.id}`),
            kind: 'row',
            row,
          });
          dataRowIndex += 1;
        }
      }
    }
  } else {
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];

      rowTrackIndexById.set(row.id, gridRows.length);
      gridRows.push({
        dataRowIndex: index,
        key: toTrackKey(`row:${row.id}`),
        kind: 'row',
        row,
      });
    }
  }

  const colIndexById = new Map<string, number>();
  const gridColTracks: GridTrackInput[] = visProperties.map(
    (property, index) => {
      colIndexById.set(property.id, index);

      return {
        key: toTrackKey(property.id),
        measured: true,
        size: resolvedColumnWidth(property),
      };
    }
  );
  const gridRowTracks: GridTrackInput[] = gridRows.map((entry) => ({
    key: entry.key,
  }));

  const toGridCoord = (cell: GridCell | null): GridCellCoord | null => {
    if (!cell) return null;

    const col = colIndexById.get(cell.columnId);

    if (col === undefined) return null;
    if (cell.rowId === null) return { col, row: 0 };

    const row = rowTrackIndexById.get(cell.rowId);

    return row === undefined ? null : { col, row };
  };

  const activeCell = toGridCoord(cursor);
  const editingCoord = toGridCoord(editing?.cell ?? null);
  const retainedCells: GridCellCoord[] = [
    editingCoord,
    menu ? { col: colIndexById.get(menu) ?? -1, row: 0 } : null,
    rowMenuId ? { col: 0, row: rowTrackIndexById.get(rowMenuId) ?? -1 } : null,
    overRow ? { col: 0, row: rowTrackIndexById.get(overRow.id) ?? -1 } : null,
    dragColId ? { col: colIndexById.get(dragColId) ?? -1, row: 0 } : null,
    overColId ? { col: colIndexById.get(overColId) ?? -1, row: 0 } : null,
  ].filter(
    (coord): coord is GridCellCoord =>
      coord !== null && coord.row >= 0 && coord.col >= 0
  );

  const gridWindow = useGridWindow({
    activeCell,
    colOverscan: COL_OVERSCAN,
    cols: gridColTracks,
    defaultColWidth: DEFAULT_COL_WIDTH,
    defaultRowHeight: DEFAULT_ROW_HEIGHT,
    pinnedCols: pinLeftCols ? 1 : 0,
    pinnedRows: 1,
    retainedCells,
    rowOverscan: ROW_OVERSCAN,
    rows: gridRowTracks,
    scrollElement,
    tableRef,
  });

  const {
    map: gridMap,
    measureRow,
    scrollToCell,
    window: { colSegments, mountedRows, rowSegments },
  } = gridWindow;
  const renderedColCount = colSegments.length + (edit ? 2 : 0);
  const hasMissingCols = colSegments.some((seg) => seg.kind === 'missing');
  const titleColId =
    visProperties.find((property) => property.type === 'title')?.id ??
    gridMap.colKeyAt(0);
  const rowLayoutKey = gridColTracks
    .map((track) => `${track.key}:${track.size}`)
    .join(',');
  const rowColHeightsRef = useRef(
    new Map<
      string,
      Map<string, { height: number; value: unknown; width: number }>
    >()
  );

  useLayoutEffect(() => {
    const tableEl = tableRef.current;

    if (!tableEl) return;

    const rowById = new Map<string, DatabaseRow>();
    for (const r of rows) rowById.set(r.id, r);

    for (const cachedRowId of rowColHeightsRef.current.keys()) {
      if (!rowById.has(cachedRowId)) {
        rowColHeightsRef.current.delete(cachedRowId);
      }
    }

    const colWidthById = new Map<string, number>();
    for (let col = 0; col < gridMap.colCount; col += 1) {
      const colId = gridMap.colKeyAt(col);
      if (colId) colWidthById.set(colId, gridMap.colWidthAt(col));
    }

    const readCellValue = (dataRow: DatabaseRow, colId: string): unknown =>
      colId === titleColId ? dataRow.title : dataRow.cells[colId];
    const sameCellValue = (a: unknown, b: unknown): boolean => {
      if (Object.is(a, b)) return true;
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
        return false;
      }
      for (let i = 0; i < a.length; i += 1) {
        if (!Object.is(a[i], b[i])) return false;
      }

      return true;
    };

    const viewWin = tableEl.ownerDocument.defaultView;
    const rowEntries: Array<{
      dataRow: DatabaseRow | null;
      index: number;
      key: string;
      prevHeight: string;
      rowEl: HTMLTableRowElement;
    }> = [];

    for (const rowEl of tableEl.querySelectorAll<HTMLTableRowElement>(
      'tr[data-grid-row-index]'
    )) {
      const index = Number(rowEl.dataset.gridRowIndex);
      const key = gridMap.rowKeyAt(index);

      if (!key) continue;

      const dataRow = key.startsWith('row:')
        ? (rowById.get(key.slice(4)) ?? null)
        : null;
      rowEntries.push({
        dataRow,
        index,
        key,
        prevHeight: rowEl.style.height,
        rowEl,
      });
    }

    // Pass 1 (write): clear pinned heights together so Pass 2 triggers a single reflow.
    for (const entry of rowEntries) {
      if (entry.prevHeight) entry.rowEl.style.height = '';
    }

    // Pass 2 (read): measure row and per-cell heights without interleaved DOM writes.
    const measuredEntries = rowEntries.map((entry) => {
      const { height: mountedHeight } = entry.rowEl.getBoundingClientRect();

      if (!entry.dataRow) {
        return {
          cellMeasurements: [] as Array<{
            childHeight: number;
            colId: string;
            tdChrome: number;
            tdHeight: number;
          }>,
          entry,
          hasComputedChrome: false,
          maxChildHeight: 0,
          mountedColIds: new Set<string>(),
          mountedHeight,
        };
      }

      const mountedColIds = new Set<string>();
      const cellMeasurements: Array<{
        childHeight: number;
        colId: string;
        tdChrome: number;
        tdHeight: number;
      }> = [];
      let maxChildHeight = 0;
      let hasComputedChrome = false;

      for (const td of entry.rowEl.querySelectorAll<HTMLTableCellElement>(
        'td[data-column]'
      )) {
        const colId = td.dataset.column;
        if (!colId) continue;
        mountedColIds.add(colId);
        const child = td.firstElementChild;
        const childHeight = child ? child.getBoundingClientRect().height : 0;
        const { height: tdHeight } = td.getBoundingClientRect();
        const cs = viewWin?.getComputedStyle(td);
        const parsedChrome = cs
          ? (Number.parseFloat(cs.paddingTop) || 0) +
            (Number.parseFloat(cs.paddingBottom) || 0) +
            (Number.parseFloat(cs.borderTopWidth) || 0) +
            (Number.parseFloat(cs.borderBottomWidth) || 0)
          : 0;
        const tdChrome = Number.isFinite(parsedChrome) ? parsedChrome : 0;
        if (tdChrome > 0) hasComputedChrome = true;
        if (childHeight > maxChildHeight) maxChildHeight = childHeight;
        cellMeasurements.push({ childHeight, colId, tdChrome, tdHeight });
      }

      return {
        cellMeasurements,
        entry,
        hasComputedChrome,
        maxChildHeight,
        mountedColIds,
        mountedHeight,
      };
    });

    // Pass 3 (write): restore inline heights together before cache updates.
    for (const entry of rowEntries) {
      if (entry.prevHeight) entry.rowEl.style.height = entry.prevHeight;
    }

    for (const measured of measuredEntries) {
      const {
        cellMeasurements,
        entry,
        hasComputedChrome,
        maxChildHeight,
        mountedColIds,
        mountedHeight,
      } = measured;
      const { dataRow, index, key } = entry;
      if (!dataRow) {
        if (mountedHeight > 0) measureRow(index, key, mountedHeight);
        continue;
      }

      let colMap = rowColHeightsRef.current.get(dataRow.id);
      if (!colMap) {
        colMap = new Map();
        rowColHeightsRef.current.set(dataRow.id, colMap);
      }

      for (const [colId, cached] of colMap) {
        const width = colWidthById.get(colId);
        if (
          width === undefined ||
          width !== cached.width ||
          !sameCellValue(readCellValue(dataRow, colId), cached.value)
        ) {
          colMap.delete(colId);
        }
      }

      const fallbackChrome =
        !hasComputedChrome && maxChildHeight > 0
          ? Math.max(0, mountedHeight - maxChildHeight)
          : 0;
      for (const cell of cellMeasurements) {
        const { childHeight, colId, tdChrome, tdHeight } = cell;
        const width = colWidthById.get(colId);
        if (width === undefined) continue;
        const chrome = hasComputedChrome ? tdChrome : fallbackChrome;
        const colHeight =
          maxChildHeight > 0
            ? childHeight > 0
              ? Math.min(mountedHeight, Math.ceil(childHeight + chrome))
              : DEFAULT_ROW_HEIGHT
            : tdHeight > 0
              ? tdHeight
              : mountedHeight;
        if (colHeight > 0) {
          colMap.set(colId, {
            height: colHeight,
            value: readCellValue(dataRow, colId),
            width,
          });
        }
      }

      let offscreenPeak = 0;
      if (hasMissingCols) {
        for (const [colId, cached] of colMap) {
          if (!mountedColIds.has(colId) && cached.height > offscreenPeak) {
            offscreenPeak = cached.height;
          }
        }
      }

      const effectiveHeight = Math.max(mountedHeight, offscreenPeak);
      if (effectiveHeight > 0) {
        measureRow(index, key, effectiveHeight);
      }
    }
  }, [
    colSegments,
    gridMap,
    hasMissingCols,
    measureRow,
    mountedRows,
    rowLayoutKey,
    rows,
    titleColId,
  ]);

  const activeRow = activeCell?.row ?? null;
  const activeCol = activeCell?.col ?? null;

  useLayoutEffect(() => {
    memory.write(cursor);
    const repairFocus =
      grid.repaired &&
      lastGridFocus.current &&
      (document.activeElement === null ||
        document.activeElement === document.body);
    if (!focusCursor.current && !repairFocus) return;
    if (
      (activeRow !== null && activeRow >= gridMap.rowCount) ||
      (activeCol !== null && activeCol >= gridMap.colCount)
    ) {
      return;
    }

    focusCursor.current = false;
    const scrolled =
      activeRow !== null && activeCol !== null
        ? scrollToCell(activeRow, activeCol, 'auto')
        : false;

    focusCell(tableRef.current, cursor, scrolled);
  }, [
    activeCol,
    activeRow,
    cursor,
    grid.repaired,
    gridMap.colCount,
    gridMap.rowCount,
    memory,
    scrollToCell,
  ]);

  const editingRow = editingCoord?.row ?? null;
  const editingCol = editingCoord?.col ?? null;

  useLayoutEffect(() => {
    const editKey =
      editingRow === null || editingCol === null
        ? null
        : `${editingRow}:${editingCol}`;

    if (editKey === lastScrolledEditRef.current) return;
    if (editingRow === null || editingCol === null) {
      lastScrolledEditRef.current = null;

      return;
    }
    if (editingRow >= gridMap.rowCount || editingCol >= gridMap.colCount) {
      return;
    }

    lastScrolledEditRef.current = editKey;
    scrollToCell(editingRow, editingCol, 'auto');
  }, [
    editingCol,
    editingRow,
    gridMap.colCount,
    gridMap.rowCount,
    scrollToCell,
  ]);

  const select = (cell: GridCell, focus: boolean) => {
    focusCursor.current = focus;
    setGrid((current) => ({ ...current, cell, range: null, repaired: false }));
  };

  const selectRange = (range: GridRange, cell: GridCell, focus: boolean) => {
    focusCursor.current = focus;
    setGrid((current) => ({ ...current, cell, range, repaired: false }));
  };

  const bounds = rangeBounds(shape, grid.range);

  const startEdit = (cell: GridCell, text: string | null) => {
    const property = visProperties.find(
      (candidate) => candidate.id === cell.columnId
    );

    if (
      property &&
      property.type !== 'title' &&
      isReadOnlyPropertyType(property.type)
    ) {
      select(cell, true);

      return;
    }

    setEditing({ anchor: findCellElement(tableRef.current, cell), cell, text });
    select(cell, false);
  };

  const endEdit = (cell: GridCell, end: EditEnd) => {
    setEditing(null);
    if (end === 'blur') return;

    const command =
      end === 'stay'
        ? null
        : gridCommand(shape, cell, {
            ...END_KEYS[end],
            altKey: false,
            ctrlKey: false,
            metaKey: false,
          });

    if (command?.type === 'move') {
      select(command.cell, true);
    } else {
      select(cell, true);
    }
  };

  const locate = (target: EventTarget) => {
    const element = (target as HTMLElement).closest<HTMLElement>(
      '[data-column]'
    );
    const cell = element && readCellElement(element);
    const property = visProperties.find(
      (candidate) => candidate.id === cell?.columnId
    );

    if (!cell || !property) return null;

    return {
      cell,
      property,
      row: rows.find((candidate) => candidate.id === cell.rowId),
    };
  };

  const toggleCheckbox = (property: ValueProperty, row: DatabaseRow) => {
    if (!edit) return;

    const cellView = readCell(property, row.cells[property.id]);

    edit.write([
      {
        cells: {
          [property.id]:
            cellView.type === 'checkbox' && cellView.value ? null : true,
        },
        rowId: row.id,
      },
    ]);
  };

  const editOnPointer = (target: EventTarget) => {
    const hit = locate(target);

    if (
      !edit ||
      !hit?.row ||
      (target as Element).closest(
        'a, button, input, textarea, [role="checkbox"]'
      )
    ) {
      return;
    }

    if (hit.property.type === 'checkbox') {
      toggleCheckbox(hit.property, hit.row);

      return;
    }

    if (!canEditAsText(hit.property)) return;

    startEdit(hit.cell, null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const hit = locate(event.target);

    if (
      event.defaultPrevented ||
      isComposingKeyEvent(event) ||
      !hit ||
      isTyping(event.target)
    ) {
      return;
    }

    const { cell, property, row } = hit;

    if (
      edit &&
      row &&
      ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')
    ) {
      event.preventDefault();
      setRowMenuId(row.id);

      return;
    }

    const command = gridCommand(shape, cell, event, grid.range);

    if (!command) return;
    if (command.type === 'leave') {
      if (grid.range) setGrid((current) => ({ ...current, range: null }));
      return;
    }
    if (command.type === 'edit' && command.text === '') {
      if (property.type !== 'title') flushSync(() => startEdit(cell, ''));

      return;
    }

    event.preventDefault();

    switch (command.type) {
      case 'move': {
        select(command.cell, true);
        break;
      }
      case 'extend': {
        selectRange(command.range, command.range.focus, true);
        break;
      }
      case 'select': {
        selectRange(command.range, cell, false);
        break;
      }
      case 'edit': {
        if (property.type !== 'title' || command.text === null) {
          startEdit(cell, command.text);
        }
        break;
      }
      case 'openMenu': {
        setMenu(cell.columnId);
        break;
      }
      case 'openRow': {
        if (row?.canOpen) openPage(row.id);
        break;
      }
      case 'toggle': {
        if (row && edit && property.type !== 'title') {
          toggleCheckbox(property, row);
        }
        break;
      }
      case 'clear': {
        edit?.write(clearWrites(table, command.bounds));
        break;
      }
      case 'fill': {
        edit?.write(fillWrites(table, command.bounds));
        break;
      }
      case 'copy': {
        const { bounds: copyBounds, cut } = command;
        const data = copyBounds
          ? copyCells(table, copyBounds)
          : { 'text/plain': property.name };

        if (copyData(data) && copyBounds && cut) {
          edit?.write(clearWrites(table, copyBounds));
        }
        break;
      }
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTableElement>) => {
    const hit = locate(event.target);

    if (!hit || isTyping(event.target)) return;

    event.preventDefault();

    const clip = edit && hit.row ? readPaste(event.clipboardData) : null;

    if (!edit || !clip) return;

    const top = rows.findIndex((row) => row.id === hit.cell.rowId);
    const left = visProperties.indexOf(hit.property);
    const pasteBounds = bounds ?? { bottom: top, left, right: left, top };
    const plan = pastePlan(
      { properties: visProperties, rows },
      pasteBounds,
      clip,
      createDatabaseKey
    );
    const defaults = defaultRowValuesForFilters(database.properties, view);
    const added = plan.added.map((row) => ({
      ...row,
      cells: { ...defaults.cells, ...row.cells },
      ...(row.title === undefined && defaults.title !== undefined
        ? { title: defaults.title }
        : {}),
    }));

    if (edit.write(plan.rows, { added, options: plan.options })) {
      onPinRows(added.map((row) => row.rowId));
    }
  };

  const addRow = (
    rowEdit: DatabaseEdit,
    afterRowId?: string,
    cells?: Record<string, Cell | null>
  ) => {
    const targetAfterRowId =
      afterRowId && canReorderRows && database.rows.at(-1)?.id !== afterRowId
        ? afterRowId
        : undefined;

    if (onAddRow) {
      onAddRow({
        ...(targetAfterRowId ? { afterRowId: targetAfterRowId } : {}),
        ...(cells ? { cells } : {}),
      });

      return;
    }

    const rowId = createDatabaseKey();
    const defaults = defaultRowValuesForFilters(database.properties, view);
    const addedRow = {
      cells: { ...defaults.cells, ...cells },
      rowId,
      ...(defaults.title !== undefined ? { title: defaults.title } : {}),
    };
    const wrote =
      targetAfterRowId && rowEdit.writeAndReorder
        ? rowEdit.writeAndReorder(
            [],
            { afterRowId: targetAfterRowId, rowId },
            { added: [addedRow] }
          )
        : rowEdit.write([], { added: [addedRow] });

    if (wrote) {
      if (targetAfterRowId && !rowEdit.writeAndReorder) {
        rowEdit.reorderRows(rowId, targetAfterRowId);
      }
      onPinRows([rowId]);
      setNewRowId(rowId);
    }
  };

  const startResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    property: Property
  ) => {
    if (!edit || event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();
    resizeCleanupRef.current?.();

    const startX = event.clientX;
    const startWidth = resolvedColumnWidth(property);
    let currentWidth = startWidth;

    const onMove = (moveEvent: PointerEvent) => {
      currentWidth = clampColumnWidth(startWidth + moveEvent.clientX - startX);
      setDragWidths((current) => ({ ...current, [property.id]: currentWidth }));
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };

    const onUp = () => {
      cleanup();
      setDragWidths((current) => {
        const next = { ...current };

        delete next[property.id];

        return next;
      });
      if (currentWidth !== columnWidth(property.id, view)) {
        onPatchConfig({ columnWidths: { [property.id]: currentWidth } });
      }
    };

    resizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleColDragStart = (
    event: DragEvent<HTMLTableCellElement>,
    propertyId: string
  ) => {
    if (!edit || propertyId === title.id) return;

    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-database-col', propertyId);
    setDragColId(propertyId);
  };

  const handleColDrop = (
    event: DragEvent<HTMLTableCellElement>,
    targetId: string
  ) => {
    if (!dragColId) return;

    event.preventDefault();
    event.stopPropagation();
    const sourceId = dragColId;

    setDragColId(null);
    setOverColId(null);

    if (!edit || !sourceId || sourceId === targetId || targetId === title.id) {
      return;
    }

    const [, ...allValues] = database.properties;
    const targetIndex = allValues.findIndex((p) => p.id === targetId);

    if (targetIndex === -1) return;

    edit.changeSchema({
      index: targetIndex,
      propertyId: sourceId,
      type: 'moveProperty',
    });
  };

  const handleRowDragStart = (
    event: DragEvent<HTMLButtonElement>,
    row: DatabaseRow
  ) => {
    if (!canReorderRows) return;

    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-database-row', row.id);
    attachRowDragPreview(
      event,
      event.currentTarget.closest('tr'),
      row,
      scrollElement
    );
    setRowMenuId(null);
    dragRowIdRef.current = row.id;
    setDragRowId(row.id);
  };

  const updateOverRow = (
    next: { id: string; position: 'above' | 'below' } | null
  ) => {
    const { current } = overRowRef;

    if (
      current === next ||
      (current &&
        next &&
        current.id === next.id &&
        current.position === next.position)
    ) {
      return;
    }

    overRowRef.current = next;
    setOverRow(next);
  };

  const commitRowDrop = (targetRowId: string, position: 'above' | 'below') => {
    const sourceId = dragRowIdRef.current;

    dragRowIdRef.current = null;
    setDragRowId(null);
    updateOverRow(null);

    if (!edit || !canReorderRows || !sourceId || sourceId === targetRowId) {
      return;
    }

    const targetIndex = rows.findIndex((row) => row.id === targetRowId);

    if (targetIndex === -1) return;

    let afterRowId: string | null;

    if (position === 'above') {
      const prev = targetIndex > 0 ? rows[targetIndex - 1] : null;

      if (prev?.id === sourceId) return;

      afterRowId = prev ? prev.id : null;
    } else {
      if (rows[targetIndex + 1]?.id === sourceId) return;

      afterRowId = targetRowId;
    }

    edit.reorderRows(sourceId, afterRowId);
  };

  const handleRowDragOver = (
    event: DragEvent<HTMLTableRowElement>,
    rowId: string
  ) => {
    if (!canReorderRows || !dragRowIdRef.current) {
      return;
    }

    event.stopPropagation();
    if (dragRowIdRef.current === rowId) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      updateOverRow(null);

      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';

    const rect = event.currentTarget.getBoundingClientRect();
    const position =
      event.clientY < rect.top + rect.height / 2 ? 'above' : 'below';

    updateOverRow({ id: rowId, position });
  };

  const handleRowDrop = (
    event: DragEvent<HTMLTableRowElement>,
    targetRowId: string
  ) => {
    if (!dragRowIdRef.current) return;

    event.preventDefault();
    event.stopPropagation();
    const position =
      overRowRef.current?.id === targetRowId
        ? overRowRef.current.position
        : 'below';

    commitRowDrop(targetRowId, position);
  };

  const handleHostDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canReorderRows || !dragRowIdRef.current || rows.length === 0) {
      return;
    }

    const tbody = tableRef.current?.tBodies[0];
    const tbodyRect = tbody?.getBoundingClientRect();
    const firstRow = rows[0];
    const lastRow = rows.at(-1);
    let nextTarget = overRowRef.current;

    if (tbodyRect && tbodyRect.height > 0) {
      if (event.clientY <= tbodyRect.top) {
        nextTarget =
          firstRow && firstRow.id !== dragRowIdRef.current
            ? { id: firstRow.id, position: 'above' }
            : null;
      } else if (event.clientY >= tbodyRect.bottom) {
        nextTarget =
          lastRow && lastRow.id !== dragRowIdRef.current
            ? { id: lastRow.id, position: 'below' }
            : null;
      }
    } else {
      const target = event.target as HTMLElement | null;

      if (target?.closest('thead')) {
        nextTarget =
          firstRow && firstRow.id !== dragRowIdRef.current
            ? { id: firstRow.id, position: 'above' }
            : null;
      } else if (
        target?.closest('tfoot') ||
        target?.closest('[aria-label="New row"]')
      ) {
        nextTarget =
          lastRow && lastRow.id !== dragRowIdRef.current
            ? { id: lastRow.id, position: 'below' }
            : null;
      }
    }

    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    updateOverRow(nextTarget);
  };

  const handleHostDragLeave = (event: DragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;

    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    if (dragRowIdRef.current) {
      updateOverRow(null);
    }
    if (dragColId) {
      setOverColId(null);
    }
  };

  const handleHostDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!dragRowIdRef.current) return;

    event.preventDefault();
    event.stopPropagation();
    const target = overRowRef.current;

    if (!target) {
      dragRowIdRef.current = null;
      setDragRowId(null);
      updateOverRow(null);

      return;
    }

    commitRowDrop(target.id, target.position);
  };

  const duplicateRows = async (rowIds: readonly string[]) => {
    if (!edit) return;

    const created = await edit.duplicateRows(rowIds);

    if (created.length > 0) {
      onPinRows(created);
    }
  };

  const header = (property: Property, colIndex: number) => {
    const width = resolvedColumnWidth(property);
    const isValue = property.type !== 'title';
    const leftTarget = isValue
      ? moveVisiblePropertyIndex(
          database.properties,
          view.config.hiddenProperties,
          property.id,
          'left'
        )
      : null;
    const rightTarget = isValue
      ? moveVisiblePropertyIndex(
          database.properties,
          view.config.hiddenProperties,
          property.id,
          'right'
        )
      : null;

    return (
      <th
        {...pickGridCellAriaProps(gridWindow.getCellProps(0, colIndex))}
        className={cn(
          'group/col sticky top-0 border-y border-r border-border bg-background h-12 px-2 py-0 text-left font-normal md:h-auto md:py-1.5 pointer-coarse:h-12 pointer-coarse:py-0',
          isValue
            ? 'z-20'
            : cn(
                'z-20 max-sm:pl-0',
                pinLeftCols &&
                  cn(
                    'sm:z-30',
                    edit ? TITLE_LEFT : 'sm:left-0',
                    isScrolledLeft && STICKY_SCROLLED_EDGE
                  )
              ),
          overColId === property.id &&
            dragColId !== property.id &&
            'border-l-2 border-l-editor-primary',
          focusRing
        )}
        data-column={property.id}
        data-row=""
        draggable={Boolean(edit && isValue)}
        key={property.id}
        onDragEnd={(event) => {
          event.stopPropagation();
          setDragColId(null);
          setOverColId(null);
        }}
        onDragOver={(event) => {
          if (!edit || !dragColId || !isValue || dragColId === property.id) {
            return;
          }

          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'move';
          setOverColId(property.id);
        }}
        onDragStart={(event) => handleColDragStart(event, property.id)}
        onDrop={(event) => handleColDrop(event, property.id)}
        style={{ width }}
        tabIndex={
          cursor.rowId === null && cursor.columnId === property.id ? 0 : -1
        }
      >
        <PropertyHeader
          autofill={autofill}
          canMoveLeft={leftTarget !== null}
          canMoveRight={rightTarget !== null}
          edit={edit}
          onDelete={
            isValue
              ? () => {
                  const surviving = shape.columns.filter(
                    (candidate) => candidate.id !== property.id
                  );
                  const deletedIndex = shape.columns.findIndex(
                    (candidate) => candidate.id === property.id
                  );
                  const fallback =
                    surviving[Math.min(deletedIndex, surviving.length - 1)] ??
                    surviving[0];

                  setMenu(null);
                  if (fallback) {
                    const nextCell = { columnId: fallback.id, rowId: null };

                    select(nextCell, true);
                    requestAnimationFrame(() =>
                      focusCell(tableRef.current, nextCell)
                    );
                  }
                }
              : undefined
          }
          onFilter={
            onFilterProperty ? () => onFilterProperty(property) : undefined
          }
          onHide={
            isValue
              ? () =>
                  onPatchConfig({
                    hiddenProperties: [
                      ...view.config.hiddenProperties,
                      property.id,
                    ],
                  })
              : undefined
          }
          onMove={
            isValue && edit
              ? (direction) => {
                  const index = direction === 'left' ? leftTarget : rightTarget;

                  if (index !== null) {
                    edit.changeSchema({
                      index,
                      propertyId: property.id,
                      type: 'moveProperty',
                    });
                  }
                }
              : undefined
          }
          onOpenChange={(open) => setMenu(open ? property.id : null)}
          onReturnFocus={() =>
            focusCell(tableRef.current, { columnId: property.id, rowId: null })
          }
          onRunAutofill={
            edit && property.type !== 'title' && canAutofill(property)
              ? (scope) => autofill.run(property, viewRows, scope)
              : undefined
          }
          onSort={
            onSortProperty
              ? (direction) => onSortProperty(property.id, direction)
              : undefined
          }
          open={menu === property.id}
          property={property}
        />
        {edit && (
          <div
            aria-label={`Resize ${property.name} column`}
            aria-orientation="vertical"
            aria-valuemax={640}
            aria-valuemin={80}
            aria-valuenow={width}
            className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-editor-primary/40 max-sm:hidden pointer-coarse:hidden"
            onDoubleClick={(event) => {
              event.stopPropagation();
              onPatchConfig({ columnWidths: { [property.id]: null } });
            }}
            onPointerDown={(event) => startResize(event, property)}
            role="separator"
            tabIndex={0}
          />
        )}
      </th>
    );
  };

  const renderRow = (
    row: DatabaseRow,
    dataRowIndex: number,
    gridRowIndex: number
  ) => {
    const covered =
      bounds !== null &&
      dataRowIndex >= bounds.top &&
      dataRowIndex <= bounds.bottom;
    const measuredHeight = hasMissingCols
      ? gridMap.rowHeightAt(gridRowIndex)
      : 0;
    const minRowHeight =
      measuredHeight > DEFAULT_ROW_HEIGHT ? measuredHeight : undefined;

    return (
      <TableRow
        autofill={autofill}
        canReorder={canReorderRows}
        colSegments={colSegments}
        compactGutter={compactGutter}
        cursorColumnId={cursor.rowId === row.id ? cursor.columnId : null}
        dropPosition={overRow?.id === row.id ? overRow.position : null}
        edit={edit}
        editing={editing?.cell.rowId === row.id ? editing : null}
        getCellAriaProps={(colIndex) =>
          pickGridCellAriaProps(gridWindow.getCellProps(gridRowIndex, colIndex))
        }
        getColSpacerProps={gridWindow.getColSpacerProps}
        gridRowIndex={gridRowIndex}
        hasRowSelection={hasRowSelection}
        isDragging={dragRowId === row.id}
        isRowSelected={activeSelectedSet.has(row.id)}
        isScrolledLeft={isScrolledLeft}
        key={row.id}
        minRowHeight={minRowHeight}
        onArchive={() => {
          void edit?.archiveRows([row.id]);
        }}
        onDragEnd={(event) => {
          event.stopPropagation();
          dragRowIdRef.current = null;
          setDragRowId(null);
          updateOverRow(null);
        }}
        onDragOver={(event) => handleRowDragOver(event, row.id)}
        onDragStart={(event) => handleRowDragStart(event, row)}
        onDrop={(event) => handleRowDrop(event, row.id)}
        onDuplicate={() => {
          void duplicateRows([row.id]);
        }}
        onEdit={startEdit}
        onEnd={endEdit}
        onInsertBelow={() => {
          if (edit) addRow(edit, row.id);
        }}
        onRowMenuOpenChange={(open) => setRowMenuId(open ? row.id : null)}
        onRowMenuReturnFocus={() => focusCell(tableRef.current, cursor)}
        onSelectCheckboxClick={(shiftKey) => {
          shiftSelectRef.current = shiftKey;
        }}
        onToggleRowSelect={(checked) => toggleRowSelection(row.id, checked)}
        openPage={openPage}
        people={database.people}
        pinLeftCols={pinLeftCols}
        properties={visProperties}
        row={row}
        rowMenuOpen={rowMenuId === row.id}
        rowProps={gridWindow.getRowProps(gridRowIndex)}
        selectedFrom={covered ? bounds.left : null}
        selectedTo={covered ? bounds.right : null}
      />
    );
  };

  const mobileLeftBleed = isNarrowViewport ? edgeBleed.left : 0;
  const rightBleed = edgeBleed.right;

  return (
    <div
      className="relative"
      onDragLeave={handleHostDragLeave}
      onDragOver={handleHostDragOver}
      onDrop={handleHostDrop}
      ref={tableHostRef}
      onKeyDownCapture={(event) => {
        if (
          event.key === 'Escape' &&
          hasRowSelection &&
          !editing &&
          !menu &&
          !rowMenuId &&
          !isTyping(event.target)
        ) {
          event.preventDefault();
          event.stopPropagation();
          clearRowSelection();
        }
      }}
    >
      {edit && hasRowSelection && (
        <div
          aria-label="Row selection actions"
          className="sticky top-0 z-30 mb-1.5 flex flex-wrap items-center gap-2 rounded-md border border-border bg-background/95 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur-xs"
          data-bulk-bar=""
          role="toolbar"
        >
          <span className="font-medium text-foreground">
            {activeSelectedIds.length} selected
          </span>
          <button
            className="inline-flex min-h-12 items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40 md:min-h-0 pointer-coarse:min-h-12"
            disabled={activeSelectedIds.length > MAX_BULK_DUPLICATE}
            onClick={() => {
              void duplicateRows(activeSelectedIds).then(() => {
                clearRowSelection();
              });
            }}
            title={
              activeSelectedIds.length > MAX_BULK_DUPLICATE
                ? `Select up to ${MAX_BULK_DUPLICATE} rows to duplicate`
                : 'Duplicate selected rows'
            }
            type="button"
          >
            <CopyIcon className="size-3.5" />
            Duplicate
          </button>
          <button
            className="inline-flex min-h-12 items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-destructive hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40 md:min-h-0 pointer-coarse:min-h-12"
            disabled={activeSelectedIds.length > MAX_BULK_ARCHIVE}
            onClick={() => {
              void edit.archiveRows(activeSelectedIds).then((ok) => {
                if (ok) clearRowSelection();
              });
            }}
            title={
              activeSelectedIds.length > MAX_BULK_ARCHIVE
                ? `Select up to ${MAX_BULK_ARCHIVE} rows to move to Trash`
                : 'Move selected rows to Trash'
            }
            type="button"
          >
            <Trash2Icon className="size-3.5" />
            Move to Trash
          </button>
          <button
            className="ml-auto min-h-12 min-w-12 rounded px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground md:min-h-0 md:min-w-0 pointer-coarse:min-h-12 pointer-coarse:min-w-12"
            onClick={clearRowSelection}
            type="button"
          >
            Clear
          </button>
        </div>
      )}
      <div
        className={cn('relative', rightBleed === 0 && MOBILE_BLEED_CLASS)}
        ref={wrapperRef}
        style={
          mobileLeftBleed > 0 || rightBleed > 0
            ? {
                marginLeft: mobileLeftBleed > 0 ? -mobileLeftBleed : undefined,
                marginRight: rightBleed > 0 ? -rightBleed : undefined,
              }
            : undefined
        }
      >
        <div
          className={cn(
            'relative isolate max-h-[min(70vh,40rem)] overflow-auto pb-3',
            edit &&
              '[--db-gutter:0px] sm:ml-[calc(var(--db-bleed,3.75rem)*-1)] sm:[--db-gutter:var(--db-desktop-gutter,3.75rem)]'
          )}
          data-database-table-scroll=""
          data-scrolled-left={isScrolledLeft ? '' : undefined}
          onScroll={() => {
            addScrollLeftRef.current = null;
          }}
          ref={attachScrollElement}
          style={
            (edit && desktopGutter) || mobileLeftBleed > 0 || rightBleed > 0
              ? {
                  ...(edit && desktopGutter
                    ? {
                        '--db-bleed': `${desktopGutter.bleed}px`,
                        '--db-desktop-gutter': `${desktopGutter.gutter}px`,
                      }
                    : undefined),
                  ...(mobileLeftBleed > 0
                    ? { paddingLeft: mobileLeftBleed }
                    : undefined),
                  ...(rightBleed > 0
                    ? { paddingRight: rightBleed }
                    : undefined),
                }
              : undefined
          }
        >
          <table
            {...gridWindow.getGridProps()}
            aria-readonly={edit ? undefined : true}
            className={cn(
              'min-w-full table-fixed border-separate border-spacing-0 text-sm',
              edit &&
                'w-[calc(var(--db-gutter,3.75rem)+var(--db-cols-width))] max-md:w-[calc(var(--db-gutter,3.75rem)+var(--db-cols-width)+0.5rem)] pointer-coarse:w-[calc(var(--db-gutter,3.75rem)+var(--db-cols-width)+0.5rem)]'
            )}
            style={
              edit
                ? ({
                    '--db-cols-width': `${totalColsWidth}px`,
                  } as React.CSSProperties)
                : { width: totalColsWidth }
            }
            onBlur={(event) => {
              lastGridFocus.current =
                event.relatedTarget === null &&
                (event.target as HTMLElement).closest('[data-column]') !== null;
            }}
            onClick={(event) => {
              if (!event.shiftKey) editOnPointer(event.target);
            }}
            onFocus={(event) => {
              const element = (
                event.target as HTMLElement
              ).closest<HTMLElement>('[data-column]');

              lastGridFocus.current = element !== null;
              if (!element) return;

              const cell = readCellElement(element);

              setGrid((current) =>
                current.cell.rowId === cell.rowId &&
                current.cell.columnId === cell.columnId
                  ? current
                  : { ...current, cell, range: null, repaired: false }
              );
            }}
            onKeyDown={onKeyDown}
            onMouseDown={(event) => {
              const element = (
                event.target as HTMLElement
              ).closest<HTMLElement>('[data-column]');

              if (!element) return;
              if (!event.shiftKey) {
                if (grid.range) {
                  setGrid((current) => ({ ...current, range: null }));
                }
                return;
              }

              const cell = readCellElement(element);

              if (cell.rowId === null || cursor.rowId === null) return;

              event.preventDefault();
              selectRange(
                {
                  anchor: grid.range?.anchor ?? cursor,
                  focus: cell,
                  rows: false,
                },
                cell,
                true
              );
            }}
            onPaste={onPaste}
            ref={tableRef}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- ARIA in HTML allows any role on table
            role="grid"
          >
            <colgroup>
              {edit && <col className={GUTTER_WIDTH} />}
              {colSegments.map((colSeg) => {
                if (colSeg.kind === 'missing') {
                  return (
                    <col
                      key={`col-spacer:${colSeg.start}-${colSeg.end}`}
                      style={{ width: colSeg.size }}
                    />
                  );
                }

                const property = visProperties[colSeg.index];

                if (!property) return null;

                return (
                  <col
                    key={property.id}
                    style={{ width: resolvedColumnWidth(property) }}
                  />
                );
              })}
              {edit && <col />}
            </colgroup>
            <thead className="text-muted-foreground">
              <tr
                {...gridWindow.getRowProps(0)}
                className="group/header"
                data-grid-row-index={0}
              >
                {edit && (
                  <th
                    className={cn(
                      'sticky top-0 z-20 bg-background pr-0.5 text-left font-normal',
                      !compactGutter && 'sm:pr-1',
                      pinLeftCols && 'sm:left-0 sm:z-30',
                      GUTTER_WIDTH
                    )}
                  >
                    <div className="flex items-center justify-end">
                      <button
                        aria-checked={
                          allRowsSelected
                            ? true
                            : someRowsSelected
                              ? 'mixed'
                              : false
                        }
                        aria-label="Select all visible rows"
                        className={cn(
                          'inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-muted-foreground transition-colors outline-none hover:border-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 max-sm:hidden',
                          (allRowsSelected || someRowsSelected) &&
                            'border-primary bg-primary text-primary-foreground',
                          hasRowSelection
                            ? 'opacity-100'
                            : 'invisible opacity-0 group-hover/header:visible group-hover/header:opacity-100 hover:visible hover:opacity-100 focus-visible:visible focus-visible:opacity-100'
                        )}
                        data-select-all=""
                        disabled={rows.length === 0}
                        onClick={() => {
                          if (allRowsSelected) {
                            clearRowSelection();
                          } else {
                            setSelectedRowIds(
                              new Set(rows.map((row) => row.id))
                            );
                            selectionAnchorIdRef.current = rows[0]?.id ?? null;
                          }
                        }}
                        role="checkbox"
                        tabIndex={-1}
                        type="button"
                      >
                        {allRowsSelected ? (
                          <CheckIcon className="size-3.5" />
                        ) : someRowsSelected ? (
                          <MinusIcon className="size-3.5" />
                        ) : null}
                      </button>
                    </div>
                  </th>
                )}
                {colSegments.map((colSeg) => {
                  if (colSeg.kind === 'missing') {
                    return (
                      <th
                        className="sticky top-0 z-20 border-0 bg-background p-0"
                        key={`col-spacer:${colSeg.start}-${colSeg.end}`}
                        {...gridWindow.getColSpacerProps(colSeg)}
                      />
                    );
                  }

                  const property = visProperties[colSeg.index];

                  return property ? header(property, colSeg.index) : null;
                })}
                {edit && (
                  <th className="sticky top-0 z-20 min-w-12 border-y border-border bg-background px-0 text-left font-normal md:min-w-10 md:px-1 pointer-coarse:min-w-12 pointer-coarse:px-0">
                    <AddPropertyMenu edit={edit}>
                      <button
                        aria-label="Add a property"
                        className="inline-flex min-h-12 min-w-12 touch-manipulation items-center justify-center rounded p-1 text-muted-foreground hover:bg-accent md:min-h-0 md:min-w-0 pointer-coarse:min-h-12 pointer-coarse:min-w-12"
                        data-database-add=""
                        onClick={() => {
                          addScrollLeftRef.current =
                            tableScrollRef.current?.scrollLeft ?? 0;
                        }}
                        type="button"
                      >
                        <PlusIcon className="size-4" />
                      </button>
                    </AddPropertyMenu>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {viewRows.length === 0 ? (
                <tr>
                  {edit && (
                    <td
                      aria-label="Empty row gutter"
                      className={cn(
                        'relative bg-background',
                        pinLeftCols && 'sm:sticky sm:left-0 sm:z-10',
                        GUTTER_WIDTH
                      )}
                    />
                  )}
                  <td
                    className={cn(
                      cellClassName,
                      'border-r-0 text-muted-foreground',
                      !hasActiveQuery && edit && 'cursor-pointer hover:bg-muted'
                    )}
                    colSpan={colSegments.length + (edit ? 1 : 0)}
                    onClick={
                      !hasActiveQuery && edit ? () => addRow(edit) : undefined
                    }
                  >
                    {hasActiveQuery ? (
                      <div className="flex items-center gap-2">
                        <span>No matching rows.</span>
                        <button
                          className="min-h-12 rounded border border-border bg-background px-2 py-0.5 text-xs text-foreground hover:bg-accent md:min-h-0 pointer-coarse:min-h-12"
                          onClick={onClearQuery}
                          type="button"
                        >
                          Clear search and filters
                        </button>
                      </div>
                    ) : (
                      'No pages yet.'
                    )}
                  </td>
                </tr>
              ) : (
                rowSegments.map((rowSeg) => {
                  if (rowSeg.kind === 'missing') {
                    const spacerProps = gridWindow.getRowSpacerProps(rowSeg);

                    return (
                      <tr
                        key={`row-spacer:${rowSeg.start}-${rowSeg.end}`}
                        {...spacerProps}
                      >
                        <td
                          aria-hidden="true"
                          className="border-0 p-0"
                          colSpan={renderedColCount}
                          style={{ height: spacerProps.style.height }}
                        />
                      </tr>
                    );
                  }

                  if (rowSeg.index === 0) return null;

                  const entry = gridRows[rowSeg.index];

                  if (!entry || entry.kind === 'header') return null;

                  if (entry.kind === 'group') {
                    const { group } = entry;

                    return (
                      <tr
                        {...gridWindow.getRowProps(rowSeg.index)}
                        data-database-group={group.key ?? ''}
                        data-grid-row-index={rowSeg.index}
                        key={entry.key}
                      >
                        <td
                          className="border-b border-border p-0"
                          colSpan={renderedColCount}
                        >
                          <div className="sticky left-0 inline-flex max-w-full px-1 md:pt-2 pointer-coarse:pt-0">
                            <GroupHeader
                              collapsed={isCollapsed(group)}
                              group={group}
                              onAdd={
                                edit && groupBy
                                  ? () =>
                                      addRow(edit, undefined, {
                                        [groupBy.id]: group.valueForNewRow,
                                      })
                                  : undefined
                              }
                              onToggle={() => toggleGroup(group)}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return renderRow(entry.row, entry.dataRowIndex, rowSeg.index);
                })
              )}
            </tbody>
            {viewRows.length > 0 && (
              <tfoot>
                <tr data-database-calculations="">
                  {edit && (
                    <td
                      aria-label="Calculation gutter"
                      className={cn(
                        'relative bg-background',
                        pinLeftCols && 'sm:sticky sm:left-0 sm:z-10',
                        GUTTER_WIDTH
                      )}
                    />
                  )}
                  {colSegments.map((colSeg) => {
                    if (colSeg.kind === 'missing') {
                      return (
                        <td
                          className="border-0 p-0"
                          key={`col-spacer:${colSeg.start}-${colSeg.end}`}
                          {...gridWindow.getColSpacerProps(colSeg)}
                        />
                      );
                    }

                    const property = visProperties[colSeg.index];

                    if (!property) return null;

                    return (
                      <td
                        className={cn(
                          'relative px-1 py-0 align-top md:py-0.5 pointer-coarse:py-0',
                          colSeg.index === 0 && 'max-sm:pl-0',
                          colSeg.index === 0 &&
                            pinLeftCols &&
                            cn(
                              'bg-background sm:sticky sm:z-10',
                              edit ? TITLE_LEFT : 'sm:left-0',
                              isScrolledLeft &&
                                cn('sm:border-r', STICKY_SCROLLED_EDGE)
                            )
                        )}
                        key={property.id}
                      >
                        <CalculationCell
                          onPatchConfig={onPatchConfig}
                          property={property}
                          rows={viewRows}
                          view={view}
                        />
                      </td>
                    );
                  })}
                  {edit && <td aria-label="Calculation trailing spacer" />}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        {scrollElement && canScrollLeft && !pinLeftCols && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 z-30 w-10 bg-linear-to-r from-background from-20% via-background/80 via-55% to-transparent shadow-[inset_10px_0_12px_-10px_rgba(0,0,0,0.16)] sm:hidden dark:shadow-[inset_10px_0_12px_-10px_rgba(0,0,0,0.45)]"
            data-database-scroll-fade="left"
          />
        )}
        {scrollElement && canScrollRight && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 z-30 w-10 bg-linear-to-l from-background from-20% via-background/80 via-55% to-transparent shadow-[inset_-10px_0_12px_-10px_rgba(0,0,0,0.16)] sm:w-12 dark:shadow-[inset_-10px_0_12px_-10px_rgba(0,0,0,0.45)]"
            data-database-scroll-fade="right"
          />
        )}
      </div>
      {edit && (
        <NewRowButton
          aria-label="New row"
          className="rounded-none max-sm:px-0"
          onClick={() => addRow(edit)}
        />
      )}
    </div>
  );
}
