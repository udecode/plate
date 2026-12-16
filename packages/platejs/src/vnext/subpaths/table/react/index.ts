import type * as React from 'react';
import { useCallback, useMemo, useState } from 'react';

import {
  cloneValue,
  type Editor,
  getPlainText,
  isElementNode,
  type NodeKey,
  type Path,
} from '../../../core';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
  createEmptyCell,
  createEmptyRow,
  getColSpan,
  getRowSpan,
  type TableCellElement,
  type TableElement,
  type TableLockState,
  TableMap,
  type TableResize,
  type TableRowElement,
  type TableSortDirection,
  UNLOCKED_TABLE_LOCK_STATE,
} from '../../../features/table';
import {
  toReactPlugin,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../react';

export const TablePlugin = toReactPlugin(BaseTablePlugin);
export const TableRowPlugin = toReactPlugin(BaseTableRowPlugin);
export const TableCellPlugin = toReactPlugin(BaseTableCellPlugin);

type TableNodeKey = NodeKey | string;

export type TableOverlayInitialPointer = Readonly<{
  buttons: number;
  clientX: number;
  clientY: number;
  pointerType: string;
  target: Element;
}>;

export type TableOverlayTarget = Readonly<{
  colIndex?: number;
  element: TableElement;
  initialHoveredRowKey: NodeKey | null;
  initialPointer: TableOverlayInitialPointer | null;
  rowIndex?: number;
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

export type TableOverlayDomTarget = Readonly<{
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

export type TableActiveOverlayState = Readonly<{
  active: TableOverlayTarget | null;
  authoredPreview: boolean;
  selectedCellCount: number;
  selectedTableKey: NodeKey | null;
  separateSelectedToolbar: TableOverlayDomTarget | null;
  setBusy: (busy: boolean) => void;
}>;

export type TablePageSlice = Readonly<{
  height: number;
  id: string;
  top: number;
}>;

export type TableControlsExtendPreview = Readonly<{
  axis: 'column' | 'row';
  delta: number;
}>;

export type TableControlsPlaced = Readonly<{
  colIndex: number;
  columnX: number;
  gripCol: number;
  gripRow: number;
  rowIndex: number;
}>;

export type TableControlsAxisAnchor = Readonly<{
  colOffset: number;
  key: NodeKey;
}>;

export type TableControlsColumnClickEvent = Readonly<{
  anchor: TableControlsAxisAnchor | null;
  cellPaths: Path[];
  colIndex: number;
  deleteTarget: Path | null;
  insertAfter: Path | null;
  insertBefore: Path | null;
  rtl: boolean;
  setMenuOpen: (open: boolean) => void;
}>;

export type TableControlsResult = Readonly<{
  authoredPreview: boolean;
  columnCount: number;
  columnHandleContainerProps: React.ComponentPropsWithRef<'div'>;
  columnHandleProps: React.ButtonHTMLAttributes<HTMLButtonElement>;
  columnResizeProps: React.ComponentPropsWithRef<'div'> & {
    'data-table-resize-handle': 'column-end';
  };
  columnsResizable: boolean;
  dragIndicatorProps: React.ComponentPropsWithRef<'div'>;
  extendAxis: (axis: 'column' | 'row', delta?: number) => boolean;
  extendPreview: TableControlsExtendPreview | null;
  getAxisAnchor: (
    axis: 'column' | 'row',
    index: number
  ) => TableControlsAxisAnchor | null;
  getColumnCellPaths: (colIndex: number) => Path[];
  getColumnDeleteTarget: (colIndex: number) => Path | null;
  getColumnInsertTarget: (colIndex: number, before: boolean) => Path | null;
  getExtendBarProps: (
    axis: 'column' | 'row'
  ) => React.ButtonHTMLAttributes<HTMLButtonElement> & {
    'data-table-extend-bar': 'column' | 'row';
  };
  getInsertButtonProps: (
    axis: 'column' | 'row'
  ) => React.ComponentPropsWithRef<'button'> & {
    'data-table-insert-line': 'column' | 'row';
  };
  getPlaced: () => TableControlsPlaced | null;
  gridLocked: boolean;
  hasMultiRowSelection: boolean;
  hoverIndicatorProps: React.ComponentPropsWithRef<'div'>;
  overlayProps: React.ComponentPropsWithRef<'div'>;
  refresh: () => void;
  resolveAxisIndex: (
    axis: 'column' | 'row',
    anchor: TableControlsAxisAnchor | null,
    fallback: number
  ) => number | null;
  rowCount: number;
  rowResizeProps: React.ComponentPropsWithRef<'div'> & {
    'data-table-resize-handle': 'row-end';
  };
  rowsResizable: boolean;
  setMenuOpen: (open: boolean) => void;
  suggesting: boolean;
  wrapperProps: React.HTMLAttributes<HTMLDivElement>;
}>;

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

export type TableSurfaceOptions = Readonly<{
  controlColumnWidth?: number;
  element: TableElement;
  enableSort?: boolean;
  initialHoveredRowKey?: TableNodeKey | null;
  initialPointer?: TableOverlayInitialPointer | null;
  isTableSelected: boolean;
  onBusyChange?: (busy: boolean) => void;
  tableEl: HTMLTableElement;
  tableNodeKey: TableNodeKey;
  wrapperEl: HTMLDivElement;
}>;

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

export type TableToolbarDismissalState = Readonly<{
  dismiss: () => void;
  dismissed: boolean;
  isInsideTarget: (target: Element) => boolean;
}>;

export type TableFloatingToolbarOptions = Readonly<{
  barRef?: React.RefObject<HTMLDivElement | null>;
  handleMenuOpen?: boolean;
  hasToolbarAccess?: boolean;
  ownedOverlayOpen?: boolean;
  selected?: boolean;
  selectedCellCount?: number;
  tableNodeKey: TableNodeKey;
  readonly [key: string]: unknown;
}>;

export type TableFloatingToolbarResult = Readonly<{
  isOpen: boolean;
  showContent: boolean;
  singleCell: boolean;
}>;

export type TableToolbarStateOptions = Readonly<{
  singleCell?: boolean;
  tableNodeKey?: TableNodeKey;
}>;

export type TableToolbarState = Readonly<{
  authoredPreview: boolean;
  canAlignCell: boolean;
  canDeleteCol: boolean;
  canDeleteRow: boolean;
  canDeleteTable: boolean;
  canFormatCell: boolean;
  canInsertColAfter: boolean;
  canInsertColBefore: boolean;
  canInsertRowAfter: boolean;
  canInsertRowBefore: boolean;
  canMerge: boolean;
  canMutateTable: boolean;
  canSort: boolean;
  canSplitCell: boolean;
  canSplitColumns: boolean;
  canSplitRows: boolean;
  canStyleTable: boolean;
  canUnmerge: boolean;
  copied: 'csv' | 'markdown' | null;
  copy: (format: 'csv' | 'markdown') => void;
  element: TableElement | null;
  gridLocked: boolean;
  installed: boolean;
  isDisabled: boolean;
  lockState: TableLockState;
  readOnly: boolean;
  refreshRtl: () => void;
  rtl: boolean;
  runSingleCellAction: (action: () => void) => void;
  tableSelected: boolean;
}>;

export type TableSplitCellOptions = Readonly<{
  columnsLocked?: boolean;
  max?: number;
  onSplit?: () => void;
  rowsLocked?: boolean;
}>;

export type TableSplitCellResult = Readonly<{
  applySplit: (rows?: number, columns?: number) => boolean;
  canApply: boolean;
  canDecreaseColumns: boolean;
  canDecreaseRows: boolean;
  canIncreaseColumns: boolean;
  canIncreaseRows: boolean;
  columns: number;
  decreaseColumns: () => void;
  decreaseRows: () => void;
  increaseColumns: () => void;
  increaseRows: () => void;
  max: number;
  rows: number;
}>;

interface ResolvedTableLocation {
  readonly cellElement: TableCellElement | null;
  readonly colIndex: number;
  readonly element: TableElement;
  readonly rowIndex: number;
  readonly tableKey: NodeKey | null;
  readonly tablePath: Path;
}

const PASSIVE_TABLE_ELEMENTS = new WeakMap<
  Editor,
  Set<{ readonly element: TableElement; readonly tableEl: HTMLTableElement }>
>();

function syncPassiveTableDom(
  tableEl: HTMLTableElement,
  element?: TableElement
): void {
  const widths = element?.columnWidths ?? element?.colSizes;
  if (Array.isArray(widths) && widths.length > 0) {
    tableEl.dataset.tableColCount = String(widths.length);
  }
}

export function bindPassiveTableElement(el: HTMLElement | null): () => void;
export function bindPassiveTableElement(
  editor: Editor,
  element: TableElement,
  tableEl: HTMLTableElement | null
): void;
export function bindPassiveTableElement(
  editorOrEl: Editor | HTMLElement | null,
  element?: TableElement,
  tableEl?: HTMLTableElement | null
): (() => void) | void {
  if (element === undefined) {
    const htmlEl = editorOrEl instanceof HTMLElement ? editorOrEl : null;
    if (htmlEl) {
      htmlEl.dataset.tablePassiveBound = 'true';
    }
    return () => {
      if (htmlEl) {
        delete htmlEl.dataset.tablePassiveBound;
      }
    };
  }
  const editor = editorOrEl as Editor | null;
  if (!editor || !tableEl) return;
  let set = PASSIVE_TABLE_ELEMENTS.get(editor);
  if (!set) {
    set = new Set();
    PASSIVE_TABLE_ELEMENTS.set(editor, set);
  }
  for (const entry of [...set]) {
    if (entry.tableEl === tableEl) set.delete(entry);
  }
  set.add({ element, tableEl });
  syncPassiveTableDom(tableEl, element);
}

export function schedulePassiveTableSync(
  target: Editor | HTMLElement | null
): void {
  if (!target) return;
  const run = () => {
    if (target instanceof HTMLElement) {
      if (target instanceof HTMLTableElement) {
        syncPassiveTableDom(target);
      }
      return;
    }
    const entries = PASSIVE_TABLE_ELEMENTS.get(target);
    if (!entries) return;
    for (const entry of entries) {
      syncPassiveTableDom(entry.tableEl, entry.element);
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(run);
  } else {
    run();
  }
}

function getSelectionPrimaryPath(editor: Editor): Path | null {
  const sel = editor.read.selection();
  if (!sel) return null;
  if ('anchor' in sel && sel.anchor && Array.isArray(sel.anchor.path)) {
    return sel.anchor.path;
  }
  if ('paths' in sel && Array.isArray(sel.paths) && sel.paths.length > 0) {
    return sel.paths[0];
  }
  return null;
}

function findTablePathByKeyOrElement(
  editor: Editor,
  targetKey?: TableNodeKey | null,
  targetElement?: TableElement | null
): readonly [TableElement, Path] | null {
  if (targetKey !== undefined && targetKey !== null) {
    const entry = editor.read.nodes.get(targetKey);
    if (entry && isElementNode(entry[0]) && entry[0].type === 'table') {
      return [entry[0] as TableElement, entry[1]];
    }
  }
  const walk = (
    nodes: readonly unknown[],
    prefix: Path
  ): readonly [TableElement, Path] | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      if (node.type === 'table') {
        const key = editor.read.key(path);
        if (
          (targetElement && node === targetElement) ||
          (targetKey !== undefined &&
            targetKey !== null &&
            (String(key) === String(targetKey) ||
              (typeof node.id === 'string' && node.id === String(targetKey))))
        ) {
          return [node as TableElement, path];
        }
      }
      const nested = walk(node.children, path);
      if (nested) return nested;
    }
    return null;
  };
  return walk(editor.read.children(), []);
}

function resolveTableLocation(
  editor: Editor,
  tableNodeKey?: TableNodeKey | null,
  elementHint?: TableElement | null
): ResolvedTableLocation | null {
  const selPath = getSelectionPrimaryPath(editor);
  let tableEntry: readonly [TableElement, Path] | null = null;
  let rowIndex = 0;
  let colIndex = 0;

  if (selPath) {
    for (let depth = selPath.length; depth >= 1; depth -= 1) {
      const prefix = selPath.slice(0, depth);
      const node = editor.read.node(prefix);
      if (node && isElementNode(node) && node.type === 'table') {
        const key = editor.read.key(prefix);
        if (
          tableNodeKey === undefined ||
          tableNodeKey === null ||
          String(key) === String(tableNodeKey) ||
          (typeof node.id === 'string' && node.id === String(tableNodeKey))
        ) {
          tableEntry = [node as TableElement, prefix];
          if (selPath.length > depth) rowIndex = selPath[depth];
          if (selPath.length > depth + 1) colIndex = selPath[depth + 1];
          break;
        }
      }
    }
  }

  if (!tableEntry && (tableNodeKey !== undefined || elementHint)) {
    tableEntry = findTablePathByKeyOrElement(editor, tableNodeKey, elementHint);
  }
  if (!tableEntry) return null;

  const [element, tablePath] = tableEntry;
  const rowNode = element.children[rowIndex];
  const cellNode =
    rowNode && isElementNode(rowNode) ? rowNode.children[colIndex] : undefined;
  return {
    cellElement:
      cellNode && isElementNode(cellNode)
        ? (cellNode as TableCellElement)
        : null,
    colIndex,
    element,
    rowIndex,
    tableKey: editor.read.key(tablePath),
    tablePath,
  };
}

function serializeTable(
  table: TableElement,
  format: 'csv' | 'markdown'
): string {
  const rows: string[][] = [];
  for (const child of table.children) {
    if (!isElementNode(child) || child.type !== 'tr') continue;
    const rowCells: string[] = [];
    for (const cell of child.children) {
      rowCells.push(getPlainText([cell]).replace(/\r?\n/g, ' ').trim());
    }
    rows.push(rowCells);
  }
  if (rows.length === 0) return '';
  if (format === 'csv') {
    return rows
      .map((row) =>
        row
          .map((cell) =>
            /[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell
          )
          .join(',')
      )
      .join('\n');
  }
  const width = Math.max(...rows.map((r) => r.length), 1);
  const pad = (row: string[]) =>
    Array.from({ length: width }, (_, i) =>
      (row[i] ?? '').replaceAll('|', '\\|')
    );
  const header = `| ${pad(rows[0]).join(' | ')} |`;
  const sep = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
  const body = rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`);
  return [header, sep, ...body].join('\n');
}

export function useHasTables(): boolean {
  return useEditorSelector((ed) =>
    ed.read
      .children()
      .some(
        (n) =>
          typeof n === 'object' &&
          n !== null &&
          'type' in n &&
          n.type === 'table'
      )
  );
}

export function useTableActiveOverlay(): TableActiveOverlayState {
  const [, setBusyState] = useState(false);
  const setBusy = useCallback((busy: boolean) => {
    setBusyState(busy);
  }, []);

  const selectedTableKey = useEditorSelector((ed) => {
    const loc = resolveTableLocation(ed);
    return loc?.tableKey ?? null;
  });

  const selectedCellCount = useEditorSelector((ed) => {
    const loc = resolveTableLocation(ed);
    if (!loc) return 0;
    const sel = ed.read.selection();
    if (sel && 'paths' in sel && Array.isArray(sel.paths)) {
      return sel.paths.length;
    }
    return 1;
  });

  return {
    active: null,
    authoredPreview: false,
    selectedCellCount,
    selectedTableKey,
    separateSelectedToolbar: null,
    setBusy,
  };
}

export function useTableToolbarDismissal(
  tableNodeKey: TableNodeKey
): TableToolbarDismissalState {
  const [dismissedKey, setDismissedKey] = useState<TableNodeKey | null>(null);
  const dismissed = dismissedKey === tableNodeKey;

  const dismiss = useCallback(() => {
    setDismissedKey(tableNodeKey);
  }, [tableNodeKey]);

  const isInsideTarget = useCallback(
    (target: Element) => {
      const tableMatch = target.closest(
        `[data-table-key="${String(tableNodeKey)}"], table`
      );
      return tableMatch !== null;
    },
    [tableNodeKey]
  );

  return {
    dismiss,
    dismissed,
    isInsideTarget,
  };
}

export function useTableFloatingToolbar(
  options: TableFloatingToolbarOptions
): TableFloatingToolbarResult {
  const {
    handleMenuOpen,
    hasToolbarAccess = true,
    ownedOverlayOpen,
    selected,
    selectedCellCount,
  } = options;
  return useMemo(() => {
    const open = Boolean(
      hasToolbarAccess &&
      (selected ||
        (selectedCellCount ?? 0) > 0 ||
        handleMenuOpen ||
        ownedOverlayOpen)
    );
    return {
      isOpen: open,
      showContent: open,
      singleCell: (selectedCellCount ?? 1) <= 1,
    };
  }, [
    handleMenuOpen,
    hasToolbarAccess,
    ownedOverlayOpen,
    selected,
    selectedCellCount,
  ]);
}

export function useTableSplitCell(
  options: TableSplitCellOptions = {}
): TableSplitCellResult {
  const editor = useOptionalEditor();
  const {
    columnsLocked = false,
    max = 10,
    onSplit,
    rowsLocked = false,
  } = options;
  const [rows, setRows] = useState(columnsLocked && !rowsLocked ? 2 : 1);
  const [columns, setColumns] = useState(columnsLocked ? 1 : 2);
  const effectiveRows = rowsLocked ? 1 : rows;
  const effectiveColumns = columnsLocked ? 1 : columns;

  const applySplit = useCallback(
    (nextRows = effectiveRows, nextColumns = effectiveColumns): boolean => {
      if (nextRows <= 1 && nextColumns <= 1) return false;
      if (rowsLocked && nextRows > 1) return false;
      if (columnsLocked && nextColumns > 1) return false;

      if (editor) {
        const loc = resolveTableLocation(editor);
        if (loc) {
          const tableCmds = editor.use(BaseTablePlugin).do;
          const cell = loc.cellElement;
          const isSpanned =
            cell !== null && (getColSpan(cell) > 1 || getRowSpan(cell) > 1);
          if (isSpanned) {
            tableCmds.splitCell(loc.tablePath, loc.rowIndex, loc.colIndex);
          } else {
            for (let c = 1; c < nextColumns; c += 1) {
              tableCmds.insertColumn(loc.tablePath, loc.colIndex + c);
            }
            for (let r = 1; r < nextRows; r += 1) {
              tableCmds.insertRow(loc.tablePath, loc.rowIndex + r);
            }
          }
        }
      }

      onSplit?.();
      return true;
    },
    [
      columnsLocked,
      editor,
      effectiveColumns,
      effectiveRows,
      onSplit,
      rowsLocked,
    ]
  );

  return {
    applySplit,
    canApply: effectiveRows > 1 || effectiveColumns > 1,
    canDecreaseColumns: !columnsLocked && effectiveColumns > 1,
    canDecreaseRows: !rowsLocked && effectiveRows > 1,
    canIncreaseColumns: !columnsLocked && effectiveColumns < max,
    canIncreaseRows: !rowsLocked && effectiveRows < max,
    columns: effectiveColumns,
    decreaseColumns: () => setColumns((v) => Math.max(1, v - 1)),
    decreaseRows: () => setRows((v) => Math.max(1, v - 1)),
    increaseColumns: () => setColumns((v) => Math.min(max, v + 1)),
    increaseRows: () => setRows((v) => Math.min(max, v + 1)),
    max,
    rows: effectiveRows,
  };
}

export function useTableSurface(
  options?: TableSurfaceOptions
): TableSurfaceResult {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const [menuOpen, setMenuOpenState] = useState(false);
  const [activeRowIndex, setActiveRowIndex] = useState(0);
  const [activeColIndex, setActiveColIndex] = useState(0);
  const [rowMenuOpen, setRowMenuOpen] = useState(false);
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [, setRefreshTick] = useState(0);

  const element = options?.element ?? null;
  const tableNodeKey = options?.tableNodeKey ?? null;
  const onBusyChange = options?.onBusyChange;

  const map = useMemo(
    () => (element ? TableMap.get(element) : null),
    [element]
  );
  const rowCount = map?.height ?? 0;
  const columnCount = map?.width ?? 0;

  const getTableLocation = useCallback((): ResolvedTableLocation | null => {
    if (!editor) return null;
    return resolveTableLocation(editor, tableNodeKey, element);
  }, [editor, element, tableNodeKey]);

  const setMenuOpen = useCallback(
    (open: boolean) => {
      setMenuOpenState(open);
      onBusyChange?.(open);
    },
    [onBusyChange]
  );

  const closeColumnMenu = useCallback(() => {
    setColumnMenuOpen(false);
    setMenuOpen(false);
  }, [setMenuOpen]);

  const closeRowMenu = useCallback(() => {
    setRowMenuOpen(false);
    setMenuOpen(false);
  }, [setMenuOpen]);

  const tableEl = options?.tableEl;
  const openRowMenu = useCallback(
    (target: HTMLElement) => {
      const tr = target.closest('tr');
      if (tr && tableEl) {
        const rows = Array.from(tableEl.rows);
        const idx = rows.indexOf(tr);
        if (idx !== -1) setActiveRowIndex(idx);
      }
      setRowMenuOpen(true);
      setMenuOpen(true);
    },
    [setMenuOpen, tableEl]
  );

  const refresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const columnActions = useMemo<TableColumnMenuActions>(() => {
    const withLoc = (fn: (ed: Editor, loc: ResolvedTableLocation) => void) => {
      if (!editor || readOnly) return;
      const loc = getTableLocation();
      if (!loc) return;
      fn(editor, loc);
    };

    return {
      clearContents: () =>
        withLoc((ed, loc) => {
          const colIdx = activeColIndex;
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (!isElementNode(row) || colIdx >= row.children.length) {
                continue;
              }
              tx.removeNodes([...loc.tablePath, r], colIdx, 1);
              tx.insertNodes([...loc.tablePath, r], colIdx, [
                createEmptyCell(),
              ]);
            }
          });
        }),
      deleteColumn: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.deleteColumn(
            loc.tablePath,
            activeColIndex
          );
        }),
      distributeColumns: () =>
        withLoc((ed, loc) => {
          const m = TableMap.get(loc.element);
          if (m.width <= 0) return;
          const totalWidth =
            options?.tableEl?.getBoundingClientRect().width || m.width * 120;
          const evenWidth = Math.max(48, Math.floor(totalWidth / m.width));
          const widths = Array.from({ length: m.width }, () => evenWidth);
          ed.tx((tx) => {
            tx.setNodeProps(loc.tablePath, {
              colSizes: widths,
              columnWidths: widths,
            });
          });
        }),
      duplicate: () =>
        withLoc((ed, loc) => {
          const colIdx = activeColIndex;
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (!isElementNode(row) || colIdx >= row.children.length) {
                continue;
              }
              const cloned = cloneValue(row.children[colIdx]);
              tx.insertNodes([...loc.tablePath, r], colIdx + 1, [cloned]);
            }
          });
        }),
      insertAfter: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertColumn(
            loc.tablePath,
            activeColIndex + 1
          );
        }),
      insertBefore: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertColumn(
            loc.tablePath,
            activeColIndex
          );
        }),
      move: (direction) =>
        withLoc((ed, loc) => {
          const m = TableMap.get(loc.element);
          const targetCol =
            direction === 'next' ? activeColIndex + 1 : activeColIndex - 1;
          if (targetCol < 0 || targetCol >= m.width) return;
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (
                !isElementNode(row) ||
                activeColIndex >= row.children.length ||
                targetCol >= row.children.length
              ) {
                continue;
              }
              tx.moveNode(
                [...loc.tablePath, r, activeColIndex],
                [...loc.tablePath, r, targetCol]
              );
            }
          });
          setActiveColIndex(targetCol);
        }),
      select: () =>
        withLoc((ed, loc) => {
          const firstRow = loc.element.children[0];
          if (
            !isElementNode(firstRow) ||
            activeColIndex >= firstRow.children.length
          ) {
            return;
          }
          ed.tx((tx) => {
            tx.setSelection({
              anchor: {
                offset: 0,
                path: [...loc.tablePath, 0, activeColIndex, 0, 0],
              },
              focus: {
                offset: 0,
                path: [...loc.tablePath, 0, activeColIndex, 0, 0],
              },
            });
          });
        }),
      setBackground: (color) =>
        withLoc((ed, loc) => {
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (
                !isElementNode(row) ||
                activeColIndex >= row.children.length
              ) {
                continue;
              }
              tx.setNodeProps([...loc.tablePath, r, activeColIndex], {
                background: color ?? undefined,
                backgroundColor: color ?? undefined,
              });
            }
          });
        }),
      sort: (direction) =>
        withLoc((ed, loc) => {
          const rows = loc.element.children.filter(isElementNode);
          if (rows.length <= 1) return;
          const firstCell = rows[0]?.children[0];
          const hasHeaderRow =
            isElementNode(firstCell) &&
            (firstCell.type === 'th' ||
              (firstCell as TableCellElement).header === true);
          const startIdx = hasHeaderRow ? 1 : 0;
          const sortable = rows.slice(startIdx);
          if (sortable.length <= 1) return;
          const sorted = [...sortable].sort((a, b) => {
            const cellA = a.children[activeColIndex];
            const cellB = b.children[activeColIndex];
            const cmp = getPlainText(cellA ? [cellA] : []).localeCompare(
              getPlainText(cellB ? [cellB] : [])
            );
            return direction === 'asc' ? cmp : -cmp;
          });
          ed.tx((tx) => {
            tx.removeNodes(loc.tablePath, startIdx, sortable.length);
            tx.insertNodes(loc.tablePath, startIdx, sorted.map(cloneValue));
          });
        }),
      toggleHeader: () =>
        withLoc((ed, loc) => {
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (
                !isElementNode(row) ||
                activeColIndex >= row.children.length
              ) {
                continue;
              }
              const cell = row.children[activeColIndex];
              if (!isElementNode(cell)) continue;
              const isHeader =
                cell.type === 'th' ||
                (cell as TableCellElement).header === true;
              tx.setNodeProps([...loc.tablePath, r, activeColIndex], {
                header: !isHeader,
                type: isHeader ? 'td' : 'th',
              });
            }
          });
        }),
    };
  }, [activeColIndex, editor, getTableLocation, options?.tableEl, readOnly]);

  const rowActions = useMemo<TableRowMenuActions>(() => {
    const withLoc = (fn: (ed: Editor, loc: ResolvedTableLocation) => void) => {
      if (!editor || readOnly) return;
      const loc = getTableLocation();
      if (!loc) return;
      fn(editor, loc);
    };

    return {
      clearContents: () =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row)) return;
          ed.tx((tx) => {
            tx.removeNodes(loc.tablePath, activeRowIndex, 1);
            tx.insertNodes(loc.tablePath, activeRowIndex, [
              createEmptyRow(Math.max(1, row.children.length)),
            ]);
          });
        }),
      deleteRow: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.deleteRow(loc.tablePath, activeRowIndex);
        }),
      duplicate: () =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row)) return;
          ed.tx((tx) => {
            tx.insertNodes(loc.tablePath, activeRowIndex + 1, [
              cloneValue(row),
            ]);
          });
        }),
      insertAfter: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertRow(
            loc.tablePath,
            activeRowIndex + 1
          );
        }),
      insertBefore: () =>
        withLoc((ed, loc) => {
          ed.use(BaseTablePlugin).do.insertRow(loc.tablePath, activeRowIndex);
        }),
      move: (direction) =>
        withLoc((ed, loc) => {
          const targetRow =
            direction === 'next' ? activeRowIndex + 1 : activeRowIndex - 1;
          if (targetRow < 0 || targetRow >= loc.element.children.length) return;
          ed.tx((tx) => {
            tx.moveNode(
              [...loc.tablePath, activeRowIndex],
              [...loc.tablePath, targetRow]
            );
          });
          setActiveRowIndex(targetRow);
        }),
      select: () =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row) || row.children.length === 0) return;
          ed.tx((tx) => {
            tx.setSelection({
              anchor: {
                offset: 0,
                path: [...loc.tablePath, activeRowIndex, 0, 0, 0],
              },
              focus: {
                offset: 0,
                path: [...loc.tablePath, activeRowIndex, 0, 0, 0],
              },
            });
          });
        }),
      setBackground: (color) =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row)) return;
          ed.tx((tx) => {
            for (let c = 0; c < row.children.length; c += 1) {
              tx.setNodeProps([...loc.tablePath, activeRowIndex, c], {
                background: color ?? undefined,
                backgroundColor: color ?? undefined,
              });
            }
          });
        }),
      toggleHeader: () =>
        withLoc((ed, loc) => {
          const row = loc.element.children[activeRowIndex];
          if (!isElementNode(row)) return;
          ed.tx((tx) => {
            for (let c = 0; c < row.children.length; c += 1) {
              const cell = row.children[c];
              if (!isElementNode(cell)) continue;
              const isHeader =
                cell.type === 'th' ||
                (cell as TableCellElement).header === true;
              tx.setNodeProps([...loc.tablePath, activeRowIndex, c], {
                header: !isHeader,
                type: isHeader ? 'td' : 'th',
              });
            }
          });
        }),
      toggleRepeatHeader: () =>
        withLoc((ed, loc) => {
          ed.tx((tx) => {
            tx.setNodeProps(loc.tablePath, {
              stickyHeader: !loc.element.stickyHeader,
            });
          });
        }),
    };
  }, [activeRowIndex, editor, getTableLocation, readOnly]);

  const extendAxis = useCallback(
    (axis: 'column' | 'row', delta = 1): boolean => {
      if (!editor || readOnly || delta === 0) return false;
      const loc = getTableLocation();
      if (!loc) return false;
      const cmds = editor.use(BaseTablePlugin).do;
      const count = Math.abs(Math.trunc(delta));
      let changed = false;
      for (let i = 0; i < count; i += 1) {
        const currentTable = editor.read.node(loc.tablePath);
        if (!currentTable || !isElementNode(currentTable)) break;
        const m = TableMap.get(currentTable);
        const ok =
          axis === 'row'
            ? delta > 0
              ? cmds.insertRow(loc.tablePath, m.height)
              : cmds.deleteRow(loc.tablePath, m.height - 1)
            : delta > 0
              ? cmds.insertColumn(loc.tablePath, m.width)
              : cmds.deleteColumn(loc.tablePath, m.width - 1);
        if (ok) changed = true;
      }
      return changed;
    },
    [editor, getTableLocation, readOnly]
  );

  const controls = useMemo<TableControlsResult>(
    () => ({
      authoredPreview: false,
      columnCount,
      columnHandleContainerProps: {},
      columnHandleProps: {
        onClick: () => {
          setColumnMenuOpen((v) => !v);
          setMenuOpen(!columnMenuOpen);
        },
      },
      columnResizeProps: { 'data-table-resize-handle': 'column-end' },
      columnsResizable: !readOnly && columnCount > 0,
      dragIndicatorProps: {},
      extendAxis,
      extendPreview: null,
      getAxisAnchor: (axis, index) => {
        if (!editor) return null;
        const loc = getTableLocation();
        if (!loc) return null;
        const path =
          axis === 'row'
            ? [...loc.tablePath, index]
            : [...loc.tablePath, 0, index];
        const key = editor.read.key(path);
        return key !== null
          ? { colOffset: axis === 'column' ? index : 0, key }
          : null;
      },
      getColumnCellPaths: (colIndex) => {
        const loc = getTableLocation();
        if (!loc) return [];
        const paths: Path[] = [];
        for (let r = 0; r < loc.element.children.length; r += 1) {
          const row = loc.element.children[r];
          if (isElementNode(row) && colIndex < row.children.length) {
            paths.push([...loc.tablePath, r, colIndex]);
          }
        }
        return paths;
      },
      getColumnDeleteTarget: (colIndex) => {
        const loc = getTableLocation();
        if (
          !loc ||
          columnCount <= 1 ||
          colIndex < 0 ||
          colIndex >= columnCount
        ) {
          return null;
        }
        return [...loc.tablePath, 0, colIndex];
      },
      getColumnInsertTarget: (colIndex, before) => {
        const loc = getTableLocation();
        if (!loc || colIndex < 0) return null;
        return [...loc.tablePath, 0, before ? colIndex : colIndex + 1];
      },
      getExtendBarProps: (axis) => ({
        'data-table-extend-bar': axis,
        onClick: () => {
          extendAxis(axis, 1);
        },
      }),
      getInsertButtonProps: (axis) => ({
        'data-table-insert-line': axis,
        onClick: () => {
          extendAxis(axis, 1);
        },
      }),
      getPlaced: () => ({
        colIndex: activeColIndex,
        columnX: 0,
        gripCol: activeColIndex,
        gripRow: activeRowIndex,
        rowIndex: activeRowIndex,
      }),
      gridLocked: readOnly,
      hasMultiRowSelection: false,
      hoverIndicatorProps: {},
      overlayProps: {},
      refresh,
      resolveAxisIndex: (axis, anchor, fallback) => {
        if (anchor && editor) {
          const entry = editor.read.nodes.get(anchor.key);
          if (entry) {
            const idx = axis === 'row' ? entry[1].at(-1) : entry[1].at(-1);
            if (typeof idx === 'number') return idx;
          }
        }
        return fallback;
      },
      rowCount,
      rowResizeProps: { 'data-table-resize-handle': 'row-end' },
      rowsResizable: !readOnly && rowCount > 0,
      setMenuOpen,
      suggesting: false,
      wrapperProps: {},
    }),
    [
      activeColIndex,
      activeRowIndex,
      columnCount,
      columnMenuOpen,
      editor,
      extendAxis,
      getTableLocation,
      readOnly,
      refresh,
      rowCount,
      setMenuOpen,
    ]
  );

  const activeRowNode = element?.children[activeRowIndex];
  const activeRowElement =
    activeRowNode && isElementNode(activeRowNode)
      ? (activeRowNode as TableRowElement)
      : null;
  const activeRowKey = useMemo(() => {
    if (!editor || !element) return null;
    const loc = getTableLocation();
    return loc ? editor.read.key([...loc.tablePath, activeRowIndex]) : null;
  }, [activeRowIndex, editor, element, getTableLocation]);

  const columnMenu: TableColumnMenuState | null = columnMenuOpen
    ? {
        anchor: controls.getAxisAnchor('column', activeColIndex),
        canClear: !readOnly,
        canColor: !readOnly,
        canDelete: !readOnly && columnCount > 1,
        canDistribute: !readOnly && columnCount > 1,
        canDuplicate: !readOnly,
        canHeader: !readOnly,
        canInsertAfter: !readOnly,
        canInsertBefore: !readOnly,
        canSort:
          !readOnly && Boolean(options?.enableSort ?? true) && rowCount > 1,
        colIndex: activeColIndex,
        isHeader: false,
        next: activeColIndex + 1 < columnCount,
        previous: activeColIndex > 0,
        rtl: false,
      }
    : null;

  const rowMenu: TableRowMenuState | null = rowMenuOpen
    ? {
        canClear: !readOnly,
        canColor: !readOnly,
        canDelete: !readOnly && rowCount > 1,
        canDuplicate: !readOnly,
        canHeader: !readOnly,
        canInsert: !readOnly,
        canPinHeader: !readOnly && activeRowIndex === 0,
        isHeader: activeRowIndex === 0 && Boolean(element?.stickyHeader),
        isHeaderPinned: Boolean(element?.stickyHeader),
        next: activeRowIndex + 1 < rowCount,
        previous: activeRowIndex > 0,
        rtl: false,
      }
    : null;

  return {
    activeRowElement,
    activeRowKey,
    closeColumnMenu,
    closeRowMenu,
    columnActions,
    columnMenu,
    controls,
    forceRowHandleVisible: rowMenuOpen,
    handleMenuOpen: menuOpen,
    isResizing: false,
    lockState: UNLOCKED_TABLE_LOCK_STATE,
    openRowMenu,
    pageSlices: [],
    rowActions,
    rowHandleSlotProps: { 'data-table-row-handle-slot': 'true' },
    rowMenu,
    rowSelected: Boolean(options?.isTableSelected),
  };
}

export function useTableToolbarState(
  options: TableToolbarStateOptions = {}
): TableToolbarState {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const [copied, setCopied] = useState<'csv' | 'markdown' | null>(null);
  const [rtl, setRtl] = useState(() => {
    if (typeof document === 'undefined') return false;
    const dir = document.documentElement.dir || document.body?.dir || '';
    return dir.toLowerCase() === 'rtl';
  });

  const { tableNodeKey } = options;
  const location = useEditorSelector((ed) =>
    resolveTableLocation(ed, tableNodeKey)
  );

  const refreshRtl = useCallback(() => {
    if (typeof document !== 'undefined') {
      const dir = document.documentElement.dir || document.body?.dir || '';
      setRtl(dir.toLowerCase() === 'rtl');
    }
  }, []);

  const element = location?.element ?? null;
  const map = useMemo(
    () => (element ? TableMap.get(element) : null),
    [element]
  );
  const tableSelected = location !== null;
  const canMutateTable = !readOnly && tableSelected;
  const activeCell = location?.cellElement ?? null;
  const isCellSpanned =
    activeCell !== null &&
    (getColSpan(activeCell) > 1 || getRowSpan(activeCell) > 1);
  const canDeleteRow = canMutateTable && (map?.height ?? 0) > 1;
  const canDeleteCol = canMutateTable && (map?.width ?? 0) > 1;
  const canSort = canMutateTable && (map?.height ?? 0) > 1;

  const copy = useCallback(
    (format: 'csv' | 'markdown') => {
      if (element) {
        const serialized = serializeTable(element, format);
        if (
          serialized &&
          typeof navigator !== 'undefined' &&
          navigator.clipboard?.writeText
        ) {
          void navigator.clipboard.writeText(serialized);
        }
      }
      setCopied(format);
    },
    [element]
  );

  const runSingleCellAction = useCallback(
    (action: () => void) => {
      if (!canMutateTable) return;
      action();
    },
    [canMutateTable]
  );

  return {
    authoredPreview: false,
    canAlignCell: canMutateTable,
    canDeleteCol,
    canDeleteRow,
    canDeleteTable: canMutateTable,
    canFormatCell: canMutateTable,
    canInsertColAfter: canMutateTable,
    canInsertColBefore: canMutateTable,
    canInsertRowAfter: canMutateTable,
    canInsertRowBefore: canMutateTable,
    canMerge: canMutateTable && !options.singleCell,
    canMutateTable,
    canSort,
    canSplitCell: canMutateTable,
    canSplitColumns: canMutateTable,
    canSplitRows: canMutateTable,
    canStyleTable: canMutateTable,
    canUnmerge: canMutateTable && isCellSpanned,
    copied,
    copy,
    element,
    gridLocked: readOnly,
    installed: editor !== null,
    isDisabled: !canMutateTable,
    lockState: UNLOCKED_TABLE_LOCK_STATE,
    readOnly,
    refreshRtl,
    rtl,
    runSingleCellAction,
    tableSelected,
  };
}

export type { TableResize };
