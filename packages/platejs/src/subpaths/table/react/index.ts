import type * as React from 'react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  cloneValue,
  type Editor,
  getPlainText,
  isElementNode,
  type NodeKey,
  type Path,
  PathApi,
  PointApi,
  RangeApi,
  type Selection,
} from '../../../core';
import {
  clearDOMSelection,
  usesAppleDOMHotkeys,
  writeDOMSelectionRange,
} from '../../../dom';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
  createEmptyCell,
  createEmptyRow,
  getColSpan,
  getRowSpan,
  measureDomColumnWidths,
  type TableCellElement,
  type TableElement,
  type TableLockState,
  TableMap,
  type TableResize,
  type TableRowElement,
  type TableSelection,
  type TableSortDirection,
  UNLOCKED_TABLE_LOCK_STATE,
} from '../../../features/table';
import { tableInputSlots } from '../../../features/table/input';
import {
  getPendingColumnWidthsBefore,
  isTableGridLocked,
} from '../../../features/table/presentation.internal';
import {
  toReactPlugin,
  useEditorEditableElement,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../react';

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

function tableLockStateEqual(a: TableLockState, b: TableLockState): boolean {
  if (a === b) return true;
  return (
    a.borderBottomLocked === b.borderBottomLocked &&
    a.borderLeftLocked === b.borderLeftLocked &&
    a.borderNoneLocked === b.borderNoneLocked &&
    a.borderOuterLocked === b.borderOuterLocked &&
    a.borderRightLocked === b.borderRightLocked &&
    a.borderTopLocked === b.borderTopLocked &&
    a.cellFormatLocked === b.cellFormatLocked &&
    a.columnDeleteLocked === b.columnDeleteLocked &&
    a.columnInsertAfterLocked === b.columnInsertAfterLocked &&
    a.columnInsertBeforeLocked === b.columnInsertBeforeLocked &&
    a.columnInsertLocked === b.columnInsertLocked &&
    a.rowDeleteLocked === b.rowDeleteLocked &&
    a.rowInsertAfterLocked === b.rowInsertAfterLocked &&
    a.rowInsertBeforeLocked === b.rowInsertBeforeLocked &&
    a.selectionContentLocked === b.selectionContentLocked &&
    a.sortLocked === b.sortLocked &&
    a.splitCellColumnsLocked === b.splitCellColumnsLocked &&
    a.splitCellRowsLocked === b.splitCellRowsLocked &&
    a.tableContainsLocked === b.tableContainsLocked &&
    a.tableLocked === b.tableLocked &&
    a.unmergeLocked === b.unmergeLocked
  );
}

type SharedTableResizePool = {
  listeners: Map<Element, Set<() => void>>;
  observer: ResizeObserver;
};

const sharedTableResizePools = new WeakMap<
  typeof ResizeObserver,
  SharedTableResizePool
>();

const resolveTableResizeObserverCtor = (
  element: Element
): typeof ResizeObserver | null => {
  const view =
    element.ownerDocument?.defaultView ??
    (typeof window === 'undefined' ? null : window);
  const ctor =
    view && 'ResizeObserver' in view
      ? view.ResizeObserver
      : typeof globalThis.ResizeObserver === 'function'
        ? globalThis.ResizeObserver
        : null;
  return typeof ctor === 'function' ? ctor : null;
};

const observeTableElementResize = (
  targets: ReadonlyArray<Element | null | undefined>,
  listener: () => void
): (() => void) => {
  const cleanups: Array<() => void> = [];
  for (const element of targets) {
    if (!element) continue;
    const ResizeObserverCtor = resolveTableResizeObserverCtor(element);
    if (!ResizeObserverCtor) continue;
    let pool = sharedTableResizePools.get(ResizeObserverCtor);
    if (!pool) {
      const listeners = new Map<Element, Set<() => void>>();
      const observer = new ResizeObserverCtor((entries) => {
        const toInvoke = new Set<() => void>();
        for (const entry of entries) {
          const set = listeners.get(entry.target);
          if (!set) continue;
          for (const cb of set) toInvoke.add(cb);
        }
        for (const cb of toInvoke) cb();
      });
      pool = { listeners, observer };
      sharedTableResizePools.set(ResizeObserverCtor, pool);
    }
    let set = pool.listeners.get(element);
    if (!set) {
      set = new Set();
      pool.listeners.set(element, set);
      pool.observer.observe(element);
    }
    set.add(listener);
    const activePool = pool;
    let active = true;
    cleanups.push(() => {
      if (!active) return;
      active = false;
      const currentSet = activePool.listeners.get(element);
      if (!currentSet) return;
      currentSet.delete(listener);
      if (currentSet.size === 0) {
        activePool.listeners.delete(element);
        activePool.observer.unobserve(element);
        if (
          activePool.listeners.size === 0 &&
          sharedTableResizePools.get(ResizeObserverCtor) === activePool
        ) {
          activePool.observer.disconnect();
          sharedTableResizePools.delete(ResizeObserverCtor);
        }
      }
    });
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
};

type AppliedTableSelectionAttrs = Readonly<{
  blockSelected?: boolean;
  caretColor?: boolean;
  cellSelected?: boolean;
  gridSelected?: boolean;
  edges?: string;
  expandedSelection?: boolean;
  multiRowSelection?: boolean;
  rowSelected?: boolean;
}>;

const EDGE_ATTR_BY_MASK: ReadonlyArray<string | undefined> = Object.freeze([
  undefined,
  'top',
  'bottom',
  'top bottom',
  'start',
  'top start',
  'bottom start',
  'top bottom start',
  'end',
  'top end',
  'bottom end',
  'top bottom end',
  'start end',
  'top start end',
  'bottom start end',
  'top bottom start end',
]);

function syncBooleanDataAttr(
  element: HTMLElement,
  attr: string,
  prev: boolean | undefined,
  next: boolean | undefined
): void {
  if (next) {
    if (element.getAttribute(attr) !== 'true') {
      element.setAttribute(attr, 'true');
    }
    return;
  }
  if (prev) element.removeAttribute(attr);
}

function syncAppliedTableAttrs(
  element: HTMLElement,
  prev: AppliedTableSelectionAttrs | undefined,
  next: AppliedTableSelectionAttrs | undefined
): void {
  syncBooleanDataAttr(
    element,
    'data-table-cell-selected',
    prev?.cellSelected,
    next?.cellSelected
  );
  syncBooleanDataAttr(
    element,
    'data-editor-grid-cell-selected',
    prev?.gridSelected,
    next?.gridSelected
  );
  if (next?.edges) {
    if (
      element.getAttribute('data-table-cell-selection-edges') !== next.edges
    ) {
      element.setAttribute('data-table-cell-selection-edges', next.edges);
    }
  } else if (prev?.edges) {
    element.removeAttribute('data-table-cell-selection-edges');
  }
  if (next?.caretColor) {
    if (element.style.caretColor !== 'transparent') {
      element.style.caretColor = 'transparent';
    }
  } else if (prev?.caretColor) {
    element.style.removeProperty('caret-color');
  }
  syncBooleanDataAttr(
    element,
    'data-table-block-selected',
    prev?.blockSelected,
    next?.blockSelected
  );
  syncBooleanDataAttr(
    element,
    'data-table-expanded-selection',
    prev?.expandedSelection,
    next?.expandedSelection
  );
  syncBooleanDataAttr(
    element,
    'data-multi-row-selection',
    prev?.multiRowSelection,
    next?.multiRowSelection
  );
  syncBooleanDataAttr(
    element,
    'data-table-row-selected',
    prev?.rowSelected,
    next?.rowSelected
  );
}

function readActiveTableSelection(editor: Editor): TableSelection | null {
  try {
    return editor.plugin(BaseTablePlugin).api.selection();
  } catch {
    return null;
  }
}

function buildPhysicalToOrdinalMap(map: TableMap): Map<string, number> {
  const byPhysical = new Map<string, number>();
  const rowCounts = new Map<number, number>();
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    const r = map.cellRows[ord];
    const physCol = rowCounts.get(r) ?? 0;
    rowCounts.set(r, physCol + 1);
    byPhysical.set(`${r}:${physCol}`, ord);
  }
  return byPhysical;
}

function expandRectangularCellPaths(
  table: TableElement,
  tablePath: Path,
  r1: number,
  c1: number,
  r2: number,
  c2: number
): Path[] {
  const map = TableMap.get(table);
  if (map.cellCount === 0) return [];
  if (!map.hasSpans) {
    const minRow = Math.max(0, Math.min(r1, r2));
    const maxRow = Math.min(table.children.length - 1, Math.max(r1, r2));
    const minCol = Math.max(0, Math.min(c1, c2));
    const maxCol = Math.max(c1, c2);
    const paths: Path[] = [];
    for (let r = minRow; r <= maxRow; r += 1) {
      const row = table.children[r];
      if (!row || !isElementNode(row)) continue;
      const endCol = Math.min(row.children.length - 1, maxCol);
      for (let c = minCol; c <= endCol; c += 1) {
        paths.push([...tablePath, r, c]);
      }
    }
    return paths;
  }

  const byPhysical = buildPhysicalToOrdinalMap(map);
  const ordToPhysical = new Map<number, readonly [number, number]>();
  for (const [key, ord] of byPhysical) {
    const sep = key.indexOf(':');
    ordToPhysical.set(ord, [
      Number(key.slice(0, sep)),
      Number(key.slice(sep + 1)),
    ]);
  }
  const ord1 = byPhysical.get(`${r1}:${c1}`);
  const ord2 = byPhysical.get(`${r2}:${c2}`);
  if (ord1 === undefined || ord2 === undefined) return [];

  let minRow = Math.min(map.cellRows[ord1], map.cellRows[ord2]);
  let maxRow = Math.max(
    map.cellRows[ord1] + map.cellRowSpans[ord1] - 1,
    map.cellRows[ord2] + map.cellRowSpans[ord2] - 1
  );
  let minCol = Math.min(map.cellCols[ord1], map.cellCols[ord2]);
  let maxCol = Math.max(
    map.cellCols[ord1] + map.cellColSpans[ord1] - 1,
    map.cellCols[ord2] + map.cellColSpans[ord2] - 1
  );

  let expanded = true;
  while (expanded) {
    expanded = false;
    for (let r = minRow; r <= maxRow; r += 1) {
      for (let c = minCol; c <= maxCol; c += 1) {
        const ord = map.ordinalAt(r, c);
        if (ord < 0) continue;
        const sr = map.cellRows[ord];
        const er = sr + map.cellRowSpans[ord] - 1;
        const sc = map.cellCols[ord];
        const ec = sc + map.cellColSpans[ord] - 1;
        if (sr < minRow) {
          minRow = sr;
          expanded = true;
        }
        if (er > maxRow) {
          maxRow = er;
          expanded = true;
        }
        if (sc < minCol) {
          minCol = sc;
          expanded = true;
        }
        if (ec > maxCol) {
          maxCol = ec;
          expanded = true;
        }
      }
    }
  }

  const seen = new Set<number>();
  const coords: Array<readonly [number, number]> = [];
  for (let r = minRow; r <= maxRow; r += 1) {
    for (let c = minCol; c <= maxCol; c += 1) {
      const ord = map.ordinalAt(r, c);
      if (ord < 0 || seen.has(ord)) continue;
      seen.add(ord);
      const phys = ordToPhysical.get(ord);
      if (phys) coords.push(phys);
    }
  }
  coords.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return coords.map(([r, c]) => [...tablePath, r, c]);
}

function collectAllTableCellPaths(
  table: TableElement,
  tablePath: Path
): Path[] {
  const paths: Path[] = [];
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!row || !isElementNode(row)) continue;
    for (let c = 0; c < row.children.length; c += 1) {
      if (isElementNode(row.children[c])) {
        paths.push([...tablePath, r, c]);
      }
    }
  }
  return paths;
}

function clearNativeSelectionPreservingFocus(
  editable: HTMLElement | null
): void {
  if (!editable) return;
  const doc = editable.ownerDocument;
  if (!editable.contains(doc.activeElement)) {
    editable.focus({ preventScroll: true });
  }
  const domSel = doc.defaultView?.getSelection();
  if (domSel && domSel.rangeCount > 0) {
    clearDOMSelection(domSel);
  }
}

function resolveTableDomNode(
  editor: Editor,
  editable: HTMLElement | null,
  nodeKey: NodeKey,
  node?: unknown
): HTMLElement | null {
  const resolved =
    (node ? editor.api?.dom?.resolveDOMNode?.(node) : null) ??
    editor.api?.dom?.resolveDOMNode?.(nodeKey) ??
    null;
  // While a cell portal remounts, the DOM resolver can return its table widget.
  if (
    resolved instanceof HTMLElement &&
    resolved.isConnected &&
    resolved.getAttribute('data-editor-node-key') === nodeKey &&
    (!editable || editable.contains(resolved))
  ) {
    return resolved;
  }
  if (editable) {
    const escaped = escapeTableAttrValue(String(nodeKey));
    const found = editable.querySelector<HTMLElement>(
      `[data-editor-node-key="${escaped}"]`
    );
    if (found) return found;
  }
  return null;
}

function buildGridSelection(
  tablePath: Path,
  paths: readonly Path[],
  anchorPath: Path,
  focusPath: Path,
  root?: string
): Selection {
  const depth = tablePath.length;
  const anchorCell: readonly [number, number] = [
    anchorPath[depth] ?? 0,
    anchorPath[depth + 1] ?? 0,
  ];
  const focusCell: readonly [number, number] = [
    focusPath[depth] ?? 0,
    focusPath[depth + 1] ?? 0,
  ];
  return {
    anchorCell,
    anchorCellPath: anchorPath,
    anchorPath,
    focusCell,
    focusCellPath: focusPath,
    focusPath,
    kind: 'grid',
    paths,
    tablePath,
    ...(root ? { root } : {}),
  } as unknown as Selection;
}

function selectAllInTable(editor: Editor): boolean {
  const sel = editor.read.selection();
  if (!sel) return false;
  const root =
    'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;

  if (sel.kind === 'text') {
    const anchorPath = sel.anchor.path;
    const focusPath = sel.focus.path;
    let cellPath: Path | null = null;
    let tablePath: Path | null = null;
    for (let depth = anchorPath.length; depth >= 3; depth -= 1) {
      const prefix = anchorPath.slice(0, depth);
      const node = editor.read.node(prefix, root);
      if (
        node &&
        isElementNode(node) &&
        (node.type === 'td' ||
          node.type === 'th' ||
          node.type === 'tableCell' ||
          node.type === 'tableHeader')
      ) {
        const parentTablePath = prefix.slice(0, -2);
        const tableNode = editor.read.node(parentTablePath, root);
        if (
          tableNode &&
          isElementNode(tableNode) &&
          tableNode.type === 'table'
        ) {
          cellPath = prefix;
          tablePath = parentTablePath;
        }
        break;
      }
    }
    if (!cellPath || !tablePath) return false;
    const tableNode = editor.read.node(tablePath, root);
    if (!tableNode || !isElementNode(tableNode)) return false;

    const sameCell =
      focusPath.length >= cellPath.length &&
      cellPath.every((seg, idx) => focusPath[idx] === seg);

    if (sameCell) {
      const cellStart = editor.read.points.start(cellPath, root);
      const cellEnd = editor.read.points.end(cellPath, root);
      if (cellStart && cellEnd) {
        const isFullCell =
          (PointApi.equals(sel.anchor, cellStart) &&
            PointApi.equals(sel.focus, cellEnd)) ||
          (PointApi.equals(sel.anchor, cellEnd) &&
            PointApi.equals(sel.focus, cellStart));
        if (!isFullCell) {
          editor.tx((tx) => {
            tx.setSelection({
              anchor: cellStart,
              focus: cellEnd,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          });
          return true;
        }
      }
    }

    return selectTableCells(editor, tableNode as TableElement, tablePath, root);
  }

  const tableSel = readActiveTableSelection(editor);
  if (!tableSel) return false;
  const [table, path] = tableSel.table;
  if (tableSel.cells.length < TableMap.get(table).cellCount) {
    return selectTableCells(editor, table, path, root);
  }
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parent = path.slice(0, depth);
    const node = editor.read.node(parent, root);
    if (node && isElementNode(node) && node.type === 'table') {
      return selectTableCells(editor, node as TableElement, parent, root);
    }
  }
  const anchor = editor.read.points.start([], root);
  const focus = editor.read.points.end([], root);
  if (!anchor || !focus) return false;
  editor.update.selection.set({
    anchor,
    focus,
    kind: 'text',
    ...(root ? { root } : {}),
  });
  return true;
}

function selectTableCells(
  editor: Editor,
  table: TableElement,
  path: Path,
  root?: string
) {
  const paths = collectAllTableCellPaths(table, path);
  const last = paths.at(-1);
  if (!last) return false;
  editor.tx(
    (tx) =>
      tx.setSelection(buildGridSelection(path, paths, paths[0], last, root)),
    { save: false }
  );
  clearNativeSelectionPreservingFocus(editor.api.dom.editable(root));
  return true;
}

function isImeProcessKey(event: object) {
  return (
    Reflect.get(event, 'keyCode') === 229 || Reflect.get(event, 'which') === 229
  );
}

function navigateTable(
  editor: Editor,
  event: Pick<KeyboardEvent, 'shiftKey'>,
  key: string
) {
  const selection = editor.read.selection();
  const view = readActiveTableSelection(editor);
  if (!selection || !view || !view.cells.length) return undefined;
  const [table, path] = view.table;
  const { root, cells } = view;
  if (
    selection.kind === 'node' &&
    selection.paths.some((p) => PathApi.equals(path, p))
  ) {
    return undefined;
  }
  const anchor =
    cells.find(([node]) => editor.read.key(node, root) === view.anchor)?.[1] ??
    cells[0][1];
  const focus =
    cells.find(([node]) => editor.read.key(node, root) === view.focus)?.[1] ??
    cells.at(-1)?.[1] ??
    anchor;
  const pick = selection.kind === 'grid' || selection.kind === 'node';
  const move = (target: Path, end = false) => {
    const point = end
      ? editor.read.points.end(target, root)
      : editor.read.points.start(target, root);
    if (!point) return false;
    editor.tx(
      (tx) =>
        tx.setSelection({
          anchor: point,
          focus: point,
          kind: 'text',
          ...(root ? { root } : {}),
        }),
      { save: false }
    );
    const editable = editor.api.dom.editable(root);
    const domSelection = editable?.ownerDocument.defaultView?.getSelection();
    if (
      domSelection?.anchorNode &&
      editable?.contains(domSelection.anchorNode)
    ) {
      const range = editor.api.dom.resolveDOMRange({
        anchor: point,
        focus: point,
      });
      if (range) writeDOMSelectionRange(domSelection, range);
    }
    return true;
  };
  if (isImeProcessKey(event)) {
    if (pick || cells.length > 1) move(focus, true);
    return false;
  }
  if (key === 'Tab') {
    const step = event.shiftKey ? -1 : 1;
    let rowIndex = anchor[path.length];
    let column = anchor[path.length + 1] + step;
    while (rowIndex >= 0 && rowIndex < table.children.length) {
      const row = table.children[rowIndex];
      if (!isElementNode(row)) return undefined;
      if (column >= 0 && column < row.children.length) {
        return move([...path, rowIndex, column], event.shiftKey);
      }
      rowIndex += step;
      const next = table.children[rowIndex];
      column =
        event.shiftKey && isElementNode(next) ? next.children.length - 1 : 0;
    }
    if (event.shiftKey) return move(anchor);
    editor
      .plugin(BaseTablePlugin)
      .update.insertRow({ at: anchor, select: true });
    return true;
  }
  if (key === 'Enter' && pick) return move(anchor, true);
  if (key === 'Escape' && pick) return move(focus, true);
  if (key === 'ArrowLeft' && pick) return move(cells[0][1]);
  if (key === 'ArrowRight' && pick) {
    return move(cells.at(-1)?.[1] ?? focus, true);
  }
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return undefined;
  const up = key === 'ArrowUp';
  let x: number | undefined;
  if (!pick) {
    if (selection.kind !== 'text' || !RangeApi.isCollapsed(selection)) {
      return undefined;
    }
    const point = selection.focus;
    const edge = up
      ? editor.read.points.start(anchor, root)
      : editor.read.points.end(anchor, root);
    if (
      !edge ||
      !PathApi.equals(point.path.slice(0, -1), edge.path.slice(0, -1))
    ) {
      return undefined;
    }
    const caret = Array.from(
      editor.api.dom.resolveDOMRange(selection)?.getClientRects?.() ?? []
    ).findLast((rect) => rect.height > 0);
    const block = editor.read.ranges.get(point.path.slice(0, -1));
    const rects = Array.from<DOMRect>(
      block
        ? (editor.api.dom.resolveDOMRange(block)?.getClientRects?.() ?? [])
        : []
    ).filter((rect) => rect.height > 0);
    if (caret && rects.length) {
      if (
        up
          ? caret.top > Math.min(...rects.map((rect) => rect.top)) + 1
          : caret.bottom < Math.max(...rects.map((rect) => rect.bottom)) - 1
      ) {
        return undefined;
      }
    } else if (!PointApi.equals(point, edge)) return undefined;
    x = caret?.left;
  }
  const cell = editor.plugin(BaseTablePlugin).api.cell(anchor);
  if (!cell) return undefined;
  const targetRow = cell.row + (up ? -1 : cell.rowSpan);
  const entries = getRowEntriesFromMap(table, path, targetRow);
  if (!entries.length) {
    const index = (path.at(-1) ?? 0) + (up ? -1 : 1);
    const outside = [...path.slice(0, -1), index];
    if (index >= 0 && editor.read.node(outside, root)) {
      return move(outside, up);
    }
    return pick && move(anchor, !up);
  }
  const hit =
    cell.colSpan > 1 && x !== undefined
      ? entries.find((entry) => {
          const node = editor.read.node(entry.path, root);
          const rect =
            node &&
            editor.api.dom.resolveDOMNode(node)?.getBoundingClientRect();
          return rect && x !== undefined && rect.left <= x && rect.right >= x;
        })
      : null;
  const target =
    hit ??
    entries.find((e) => e.col <= cell.col && cell.col < e.col + e.colSpan);
  return target && move(target.path, up && pick);
}

const DRAG_IGNORE_SELECTOR =
  '[data-table-resize-handle], [data-table-overlay], [data-table-column-handle], [data-table-extend-bar], [data-table-insert-line], .editor-row-drag-handle';

function TableSelectionAttributesSync({
  editableRef,
  editor: slotEditor,
}: Readonly<{
  editableRef?: React.RefObject<HTMLDivElement | null>;
  editor?: Editor;
}>): null {
  const ctxEditor = useOptionalEditor();
  const editableFromHook = useEditorEditableElement();
  const editor = slotEditor ?? ctxEditor;
  const appliedRef = useRef<Map<HTMLElement, AppliedTableSelectionAttrs>>(
    new Map()
  );
  const missingDomRef = useRef(false);
  const activeTableElRef = useRef<HTMLElement | null>(null);
  const pendingPostCommitSyncRef = useRef(false);
  const syncObserverRef = useRef<() => void>(() => {});

  const resolveEditable = useCallback(
    (): HTMLElement | null =>
      editableRef?.current ??
      editableFromHook ??
      editor?.api?.dom?.editable?.() ??
      null,
    [editableFromHook, editableRef, editor]
  );

  const clearApplied = useCallback(() => {
    const applied = appliedRef.current;
    missingDomRef.current = false;
    activeTableElRef.current = null;
    pendingPostCommitSyncRef.current = false;
    if (applied.size > 0) {
      for (const [element, prev] of applied) {
        syncAppliedTableAttrs(element, prev, undefined);
      }
      applied.clear();
    }
    syncObserverRef.current();
  }, []);

  const syncSelectionAttributes = useCallback((): boolean => {
    if (!editor) return false;
    const selection = editor.read.selection();
    if (
      !selection ||
      (selection.kind === 'text' && RangeApi.isCollapsed(selection))
    ) {
      if (appliedRef.current.size > 0 || missingDomRef.current) {
        clearApplied();
      }
      return false;
    }

    const tableSel = readActiveTableSelection(editor);
    if (
      !tableSel ||
      tableSel.cells.length === 0 ||
      (selection.kind === 'text' && tableSel.cells.length <= 1)
    ) {
      if (appliedRef.current.size > 0 || missingDomRef.current) {
        clearApplied();
      }
      return false;
    }

    const editable = resolveEditable();
    const [tableNode, tablePath] = tableSel.table;
    const isTableBlockSelection =
      selection.kind === 'node' &&
      selection.paths.length > 0 &&
      selection.paths.every((selectedPath) =>
        PathApi.equals(selectedPath, tablePath)
      );

    const map = TableMap.get(tableNode);
    const byPhysical = map.hasSpans ? buildPhysicalToOrdinalMap(map) : null;

    type GridCellMeta = Readonly<{
      cellKey: NodeKey | null;
      cellNode: TableCellElement;
      col: number;
      colSpan: number;
      ord: number;
      physCol: number;
      physRow: number;
      row: number;
      rowSpan: number;
    }>;

    const selectedMeta: GridCellMeta[] = [];
    const selectedOrdinals = tableSel.rectangular ? null : new Set<number>();
    let minGridRow = Number.POSITIVE_INFINITY;
    let maxGridRow = Number.NEGATIVE_INFINITY;
    let minGridCol = Number.POSITIVE_INFINITY;
    let maxGridCol = Number.NEGATIVE_INFINITY;

    for (const [cellNode, cellPath] of tableSel.cells) {
      const physRow = cellPath[tablePath.length] ?? 0;
      const physCol = cellPath[tablePath.length + 1] ?? 0;
      const ord = byPhysical
        ? (byPhysical.get(`${physRow}:${physCol}`) ?? -1)
        : map.ordinalAt(physRow, physCol);
      const row = ord >= 0 ? map.cellRows[ord] : physRow;
      const col = ord >= 0 ? map.cellCols[ord] : physCol;
      const rowSpan = ord >= 0 ? map.cellRowSpans[ord] : 1;
      const colSpan = ord >= 0 ? map.cellColSpans[ord] : 1;
      if (row < minGridRow) minGridRow = row;
      if (row + rowSpan - 1 > maxGridRow) maxGridRow = row + rowSpan - 1;
      if (col < minGridCol) minGridCol = col;
      if (col + colSpan - 1 > maxGridCol) maxGridCol = col + colSpan - 1;
      if (selectedOrdinals && ord >= 0) selectedOrdinals.add(ord);
      const cellKey =
        editor.read.key(cellNode, tableSel.root) ??
        editor.read.key(cellPath, tableSel.root);
      selectedMeta.push({
        cellKey,
        cellNode,
        col,
        colSpan,
        ord,
        physCol,
        physRow,
        row,
        rowSpan,
      });
    }

    const hasEdge = (
      cell: GridCellMeta,
      side: 'bottom' | 'end' | 'start' | 'top'
    ): boolean => {
      if (tableSel.rectangular) {
        if (side === 'top') return cell.row === minGridRow;
        if (side === 'bottom') {
          return cell.row + cell.rowSpan - 1 === maxGridRow;
        }
        if (side === 'start') return cell.col === minGridCol;
        return cell.col + cell.colSpan - 1 === maxGridCol;
      }
      if (side === 'top' || side === 'bottom') {
        const neighborRow =
          side === 'top' ? cell.row - 1 : cell.row + cell.rowSpan;
        for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
          const neighborOrd = map.ordinalAt(neighborRow, c);
          if (neighborOrd < 0 || !selectedOrdinals?.has(neighborOrd)) {
            return true;
          }
        }
        return false;
      }
      const neighborCol =
        side === 'start' ? cell.col - 1 : cell.col + cell.colSpan;
      for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
        const neighborOrd = map.ordinalAt(r, neighborCol);
        if (neighborOrd < 0 || !selectedOrdinals?.has(neighborOrd)) {
          return true;
        }
      }
      return false;
    };

    const tableEl = resolveTableDomNode(
      editor,
      editable,
      tableSel.tableKey,
      tableNode
    );
    const htmlTable =
      tableEl instanceof HTMLTableElement
        ? tableEl
        : (tableEl?.querySelector<HTMLTableElement>('table') ?? null);
    const tableRows =
      !map.hasSpans &&
      htmlTable !== null &&
      htmlTable.rows.length === map.height
        ? htmlTable.rows
        : null;

    const nextApplied = new Map<HTMLElement, AppliedTableSelectionAttrs>();
    let missingDom = false;

    for (const cell of selectedMeta) {
      let cellEl: HTMLElement | null = null;
      if (tableRows && cell.cellKey) {
        const tr = tableRows[cell.physRow];
        const candidate = tr?.cells[cell.physCol];
        if (
          candidate &&
          candidate.getAttribute('data-editor-node-key') === cell.cellKey
        ) {
          cellEl = candidate;
        }
      }
      if (!cellEl && cell.cellKey) {
        cellEl = resolveTableDomNode(
          editor,
          editable,
          cell.cellKey,
          cell.cellNode
        );
      }
      if (!cellEl) {
        missingDom = true;
        continue;
      }

      let edges: string | undefined;
      if (!isTableBlockSelection) {
        const mask =
          (hasEdge(cell, 'top') ? 1 : 0) |
          (hasEdge(cell, 'bottom') ? 2 : 0) |
          (hasEdge(cell, 'start') ? 4 : 0) |
          (hasEdge(cell, 'end') ? 8 : 0);
        edges = EDGE_ATTR_BY_MASK[mask];
      }

      nextApplied.set(cellEl, {
        cellSelected: true,
        gridSelected: selection.kind === 'grid',
        ...(edges ? { edges } : {}),
      });
    }

    const hasExpandedCellSelection = selectedMeta.length > 1;
    const hasMultiRowSelection =
      !isTableBlockSelection &&
      tableSel.rectangular &&
      hasExpandedCellSelection &&
      maxGridRow > minGridRow;
    const caretTarget = htmlTable ?? tableEl;

    if (tableEl) {
      const tableAttrs: AppliedTableSelectionAttrs = {
        ...(isTableBlockSelection ? { blockSelected: true } : {}),
        ...(caretTarget === tableEl ? { caretColor: true } : {}),
        ...(hasExpandedCellSelection ? { expandedSelection: true } : {}),
        ...(hasMultiRowSelection ? { multiRowSelection: true } : {}),
      };
      if (
        tableAttrs.blockSelected ||
        tableAttrs.caretColor ||
        tableAttrs.expandedSelection ||
        tableAttrs.multiRowSelection
      ) {
        nextApplied.set(tableEl, tableAttrs);
      }
      if (tableEl.hasAttribute('data-widget-key')) {
        const escapedTableKey = escapeTableAttrValue(String(tableSel.tableKey));
        const portalInnerEl =
          tableEl.querySelector<HTMLElement>(
            `:scope > [data-widget-portal="true"] [data-node-key="${escapedTableKey}"]`
          ) ??
          tableEl.querySelector<HTMLElement>(
            ':scope > [data-widget-portal="true"] > .editor-table, :scope > [data-widget-portal="true"] > [data-node-type="table"], :scope > [data-widget-portal="true"] > :first-child'
          );
        if (portalInnerEl && portalInnerEl !== tableEl) {
          const portalAttrs: AppliedTableSelectionAttrs = {
            ...(isTableBlockSelection ? { blockSelected: true } : {}),
            ...(hasExpandedCellSelection ? { expandedSelection: true } : {}),
            ...(hasMultiRowSelection ? { multiRowSelection: true } : {}),
          };
          if (
            portalAttrs.blockSelected ||
            portalAttrs.expandedSelection ||
            portalAttrs.multiRowSelection
          ) {
            nextApplied.set(portalInnerEl, portalAttrs);
          }
        }
      }
      if (caretTarget && caretTarget !== tableEl) {
        nextApplied.set(caretTarget, { caretColor: true });
      }
    } else {
      missingDom = true;
    }

    if (
      !isTableBlockSelection &&
      tableSel.rectangular &&
      minGridRow === maxGridRow &&
      minGridCol === 0 &&
      map.width > 0 &&
      maxGridCol >= map.width - 1
    ) {
      const rowNode = tableNode.children[minGridRow];
      const rowKey = rowNode ? editor.read.key(rowNode, tableSel.root) : null;
      let rowEl: HTMLElement | null = null;
      if (rowKey && tableRows) {
        const candidate = tableRows[minGridRow];
        if (
          candidate &&
          candidate.getAttribute('data-editor-node-key') === rowKey
        ) {
          rowEl = candidate;
        }
      }
      if (!rowEl && rowKey) {
        rowEl = resolveTableDomNode(editor, editable, rowKey, rowNode);
      }
      if (rowEl) {
        nextApplied.set(rowEl, { rowSelected: true });
      } else {
        missingDom = true;
      }
    }

    const prevApplied = appliedRef.current;
    for (const [element, prev] of prevApplied) {
      if (!nextApplied.has(element)) {
        syncAppliedTableAttrs(element, prev, undefined);
      }
    }
    for (const [element, next] of nextApplied) {
      syncAppliedTableAttrs(element, prevApplied.get(element), next);
    }
    appliedRef.current = nextApplied;
    missingDomRef.current = missingDom;
    activeTableElRef.current = tableEl;
    syncObserverRef.current();

    return missingDom;
  }, [clearApplied, editor, resolveEditable]);

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    let disposed = false;
    let pendingResync = false;
    let domObserver: MutationObserver | null = null;
    let observedTable: HTMLElement | null = null;
    let observedParent: HTMLElement | null = null;
    let observedFallbackRoot: HTMLElement | null = null;

    const scheduleResync = () => {
      if (pendingResync || disposed) return;
      pendingResync = true;
      queueMicrotask(() => {
        pendingResync = false;
        if (disposed) return;
        syncSelectionAttributes();
      });
    };

    const syncObserver = () => {
      const editable = resolveEditable();
      const needsWatch =
        (appliedRef.current.size > 0 || missingDomRef.current) &&
        editable !== null;

      if (!needsWatch) {
        domObserver?.disconnect();
        observedTable = null;
        observedParent = null;
        observedFallbackRoot = null;
        return;
      }
      if (typeof MutationObserver === 'undefined') return;

      const targetTable =
        activeTableElRef.current && activeTableElRef.current.isConnected
          ? activeTableElRef.current
          : null;
      const targetParent = targetTable?.parentElement ?? null;
      const fallbackRoot = targetTable ? null : editable;

      if (
        domObserver &&
        observedTable === targetTable &&
        observedParent === targetParent &&
        observedFallbackRoot === fallbackRoot
      ) {
        return;
      }

      domObserver?.disconnect();
      domObserver ??= new MutationObserver((records) => {
        if (disposed) return;
        if (missingDomRef.current || pendingPostCommitSyncRef.current) {
          pendingPostCommitSyncRef.current = false;
          syncSelectionAttributes();
          return;
        }
        if (appliedRef.current.size === 0) return;
        if (activeTableElRef.current && !activeTableElRef.current.isConnected) {
          syncSelectionAttributes();
          return;
        }
        for (const record of records) {
          if (
            record.type === 'attributes' &&
            appliedRef.current.has(record.target as HTMLElement)
          ) {
            syncSelectionAttributes();
            return;
          }
        }
        for (const element of appliedRef.current.keys()) {
          if (!element.isConnected) {
            syncSelectionAttributes();
            return;
          }
        }
      });

      if (targetTable) {
        domObserver.observe(targetTable, {
          attributeFilter: [
            'data-multi-row-selection',
            'data-table-block-selected',
            'data-table-cell-selected',
            'data-table-cell-selection-edges',
            'data-table-expanded-selection',
            'data-table-row-selected',
          ],
          attributes: true,
          childList: true,
          subtree: true,
        });
        if (targetParent && targetParent !== targetTable) {
          domObserver.observe(targetParent, { childList: true });
        }
      } else if (fallbackRoot) {
        domObserver.observe(fallbackRoot, { childList: true, subtree: true });
      }

      observedTable = targetTable;
      observedParent = targetParent;
      observedFallbackRoot = fallbackRoot;
    };

    syncObserverRef.current = syncObserver;

    if (syncSelectionAttributes()) {
      scheduleResync();
    }

    const stopCommit = editor.subscribeCommit((commit) => {
      if (
        appliedRef.current.size === 0 &&
        !missingDomRef.current &&
        !commit.selectionChanged &&
        !commit.changed.hasAny('selection')
      ) {
        return;
      }
      const hadStructureOrProps =
        commit.changed.has('structure') || commit.changed.has('properties');
      const missingDom = syncSelectionAttributes();
      if (missingDom || (appliedRef.current.size > 0 && hadStructureOrProps)) {
        pendingPostCommitSyncRef.current = true;
        scheduleResync();
      }
    });

    return () => {
      disposed = true;
      syncObserverRef.current = () => {};
      domObserver?.disconnect();
      stopCommit();
      clearApplied();
    };
  }, [clearApplied, editor, resolveEditable, syncSelectionAttributes]);

  useIsomorphicLayoutEffect(() => {
    if (missingDomRef.current || pendingPostCommitSyncRef.current) {
      pendingPostCommitSyncRef.current = false;
      syncSelectionAttributes();
      return;
    }
    const applied = appliedRef.current;
    if (applied.size === 0) return;
    for (const element of applied.keys()) {
      if (!element.isConnected) {
        syncSelectionAttributes();
        return;
      }
    }
  });

  // Multi-cell pointer drag selection
  useEffect(() => {
    if (!editor) return undefined;
    const editable = resolveEditable();
    if (!editable) return undefined;
    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const listenerTarget = win ?? doc;

    interface TableDragState {
      readonly anchorCellKey: NodeKey;
      readonly anchorCellPath: Path;
      crossedCell: boolean;
      currentCellKey: NodeKey;
      currentCellPath: Path;
      readonly tablePath: Path;
    }

    let drag: TableDragState | null = null;

    const findCellInEditable = (
      event: MouseEvent
    ): HTMLTableCellElement | null => {
      const fromTarget =
        event.target instanceof Element
          ? event.target.closest<HTMLTableCellElement>(
              'td[data-editor-node-key], th[data-editor-node-key]'
            )
          : null;
      if (fromTarget && editable.contains(fromTarget)) return fromTarget;
      const fromPoint = doc
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLTableCellElement>(
          'td[data-editor-node-key], th[data-editor-node-key]'
        );
      return fromPoint && editable.contains(fromPoint) ? fromPoint : null;
    };

    const detachDragListeners = () => {
      listenerTarget.removeEventListener(
        'mousemove',
        handleMouseMove as EventListener
      );
      listenerTarget.removeEventListener('mouseup', handleMouseUp);
      if (win) win.removeEventListener('blur', handleBlur);
    };

    const commitGridSelection = (gridSel: Selection) => {
      clearNativeSelectionPreservingFocus(editable);
      editor.tx(
        (tx) => {
          tx.setSelection(gridSel);
        },
        { origin: 'table:selection', save: false }
      );
      clearNativeSelectionPreservingFocus(editable);
      if (editor.read.selection()?.kind !== 'grid') {
        editor.tx(
          (tx) => {
            tx.setSelection(gridSel);
          },
          { origin: 'table:selection', save: false }
        );
      }
      syncSelectionAttributes();
    };

    const finishDrag = (commitNodeSelection: boolean) => {
      const activeDrag = drag;
      drag = null;
      detachDragListeners();
      if (!activeDrag || !commitNodeSelection) return;

      if (activeDrag.currentCellKey !== activeDrag.anchorCellKey) {
        const tableNode = editor.read.node(activeDrag.tablePath);
        if (
          tableNode &&
          isElementNode(tableNode) &&
          tableNode.type === 'table'
        ) {
          const depth = activeDrag.tablePath.length;
          const paths = expandRectangularCellPaths(
            tableNode as TableElement,
            activeDrag.tablePath,
            activeDrag.anchorCellPath[depth] ?? 0,
            activeDrag.anchorCellPath[depth + 1] ?? 0,
            activeDrag.currentCellPath[depth] ?? 0,
            activeDrag.currentCellPath[depth + 1] ?? 0
          );
          if (paths.length > 1) {
            commitGridSelection(
              buildGridSelection(
                activeDrag.tablePath,
                paths,
                activeDrag.anchorCellPath,
                activeDrag.currentCellPath
              )
            );
            return;
          }
        }
      }

      const sel = editor.read.selection();
      if (sel?.kind === 'text') {
        const tableSel = readActiveTableSelection(editor);
        if (tableSel && tableSel.cells.length > 1) {
          const paths = tableSel.cells.map(([, p]) => p);
          const anchorEntry =
            tableSel.cells.find(
              ([cell]) =>
                editor.read.key(cell, tableSel.root) === tableSel.anchor
            ) ?? tableSel.cells[0];
          const focusEntry =
            tableSel.cells.find(
              ([cell]) =>
                editor.read.key(cell, tableSel.root) === tableSel.focus
            ) ??
            tableSel.cells.at(-1) ??
            anchorEntry;
          commitGridSelection(
            buildGridSelection(
              tableSel.table[1],
              paths,
              anchorEntry[1],
              focusEntry[1],
              tableSel.root
            )
          );
        }
      }
    };

    const handleMouseMove = (event: MouseEvent) => {
      if (!drag) return;
      if ((event.buttons & 1) === 0) {
        finishDrag(true);
        return;
      }
      const hoveredCell = findCellInEditable(event);
      if (!hoveredCell) return;
      const hoveredKey = hoveredCell.getAttribute('data-editor-node-key');
      if (!hoveredKey || hoveredKey === drag.currentCellKey) return;
      const hoveredEntry = editor.read.nodes.get(hoveredKey);
      if (!hoveredEntry || hoveredEntry[1].length < 3) return;
      const hoveredPath = hoveredEntry[1];
      if (!PathApi.equals(hoveredPath.slice(0, -2), drag.tablePath)) return;

      drag.currentCellKey = hoveredKey;
      drag.currentCellPath = hoveredPath;

      if (hoveredKey !== drag.anchorCellKey) {
        drag.crossedCell = true;
        const backward = PathApi.compare(drag.anchorCellPath, hoveredPath) > 0;
        const anchor = backward
          ? editor.read.points.end(drag.anchorCellPath)
          : editor.read.points.start(drag.anchorCellPath);
        const focus = backward
          ? editor.read.points.start(hoveredPath)
          : editor.read.points.end(hoveredPath);
        if (anchor && focus) {
          editor.tx((tx) => {
            tx.setSelection({ anchor, focus, kind: 'text' });
          });
        }
      } else if (drag.crossedCell) {
        const originPt = editor.read.points.start(drag.anchorCellPath);
        if (originPt) {
          editor.tx((tx) => {
            tx.setSelection({
              anchor: originPt,
              focus: originPt,
              kind: 'text',
            });
          });
        }
      }
    };

    const handleMouseUp = () => {
      finishDrag(true);
    };

    const handleBlur = () => {
      finishDrag(false);
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const { target } = event;
      if (!(target instanceof Element)) return;
      if (target.closest(DRAG_IGNORE_SELECTOR)) return;

      const cellEl = target.closest<HTMLTableCellElement>(
        'td[data-editor-node-key], th[data-editor-node-key]'
      );
      if (!cellEl || !editable.contains(cellEl)) return;
      const cellKey = cellEl.getAttribute('data-editor-node-key');
      if (!cellKey) return;
      const cellEntry = editor.read.nodes.get(cellKey);
      if (!cellEntry || cellEntry[1].length < 3) return;
      const cellPath = cellEntry[1];
      const tablePath = cellPath.slice(0, -2);
      const tableNode = editor.read.node(tablePath);
      if (
        !tableNode ||
        !isElementNode(tableNode) ||
        tableNode.type !== 'table'
      ) {
        return;
      }

      const curSel = editor.read.selection();
      if (curSel?.kind === 'grid') {
        const startPt = editor.read.points.start(cellPath, curSel.root);
        if (startPt) {
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: startPt,
                focus: startPt,
                kind: 'text',
                ...(curSel.root !== undefined ? { root: curSel.root } : {}),
              });
            },
            { origin: 'table:selection', save: false }
          );
          syncSelectionAttributes();
        }
      }

      drag = {
        anchorCellKey: cellKey,
        anchorCellPath: cellPath,
        crossedCell: false,
        currentCellKey: cellKey,
        currentCellPath: cellPath,
        tablePath,
      };
      listenerTarget.addEventListener(
        'mousemove',
        handleMouseMove as EventListener
      );
      listenerTarget.addEventListener('mouseup', handleMouseUp);
      if (win) win.addEventListener('blur', handleBlur);
    };

    editable.addEventListener('mousedown', handleMouseDown);
    return () => {
      editable.removeEventListener('mousedown', handleMouseDown);
      listenerTarget.removeEventListener(
        'mousemove',
        handleMouseMove as EventListener
      );
      listenerTarget.removeEventListener('mouseup', handleMouseUp);
      if (win) win.removeEventListener('blur', handleBlur);
      finishDrag(false);
    };
  }, [editor, resolveEditable, syncSelectionAttributes]);

  return null;
}

/** React plugin for table cell elements. */
export const TableCellPlugin = toReactPlugin(BaseTableCellPlugin);

/** React plugin for table row elements with selection attribute syncing. */
export const TableRowPlugin = toReactPlugin(BaseTableRowPlugin).extend({
  dependencies: [TableCellPlugin],
  slots: {
    afterEditable: TableSelectionAttributesSync,
  },
});

function writeSelectedCells({
  editor,
  event,
}: {
  editor: Editor;
  event: ClipboardEvent;
}) {
  if (event.defaultPrevented || !event.clipboardData) return undefined;
  const selection = editor.read.selection();
  if (selection?.kind !== 'grid' && selection?.kind !== 'node') {
    return undefined;
  }
  const view = readActiveTableSelection(editor);
  if (
    !view ||
    !view.cells.length ||
    (selection.kind === 'node' &&
      selection.paths.some((p) => p.length !== view.table[1].length + 2))
  ) {
    return undefined;
  }
  const cut = event.type === 'cut';
  if (
    !view.rectangular ||
    (cut &&
      (editor.read.view.isReadOnly() ||
        readAuthoredViewState(editor).authoredPreview))
  ) {
    return true;
  }
  const { minRow, maxRow, minCol, maxCol } = view.bounds;
  const map = TableMap.get(view.table[0]);
  const allCells = view.table[0].children.flatMap((row) =>
    isElementNode(row) ? row.children : []
  );
  const lines: string[] = [];
  for (let r = minRow; r <= maxRow; r++) {
    const fields: string[] = [];
    for (let c = minCol; c <= maxCol; c++) {
      const ordinal = map.ordinalAt(r, c);
      const cell =
        ordinal >= 0 &&
        map.cellRows[ordinal] === r &&
        map.cellCols[ordinal] === c
          ? allCells[ordinal]
          : null;
      const text =
        cell && isElementNode(cell) ? getPlainText(cell.children) : '';
      fields.push(
        /^"|[\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
      );
    }
    lines.push(fields.join('\t'));
  }
  editor.api.dom.clipboard.writeSelection(event.clipboardData);
  event.clipboardData.setData('text/plain', `${lines.join('\n')}\n`);
  if (cut) editor.plugin(BaseTablePlugin).update.clearCells();
  return true;
}

/** Enable table range editing and clipboard handling for a custom grid schema. */
export { tableInputSlots };

/** React plugin for table blocks with keyboard navigation and cell selection. */
export const TablePlugin = toReactPlugin(BaseTablePlugin).extend({
  dependencies: [TableRowPlugin],
  shortcuts: {
    tab: {
      keys: 'tab',
      priority: 10,
      handler: ({ editor }) =>
        navigateTable(editor, { shiftKey: false }, 'Tab') ?? false,
    },
    untab: {
      keys: 'shift+tab',
      priority: 10,
      handler: ({ editor }) =>
        navigateTable(editor, { shiftKey: true }, 'Tab') ?? false,
    },
  },
  on: {
    paste: ({
      editor,
      event,
      onPasteResult,
    }: {
      editor: Editor;
      event: ClipboardEvent;
      onPasteResult?: (result: {
        diagnostics: readonly unknown[];
        inserted: boolean;
      }) => void;
    }) => {
      if (
        event.defaultPrevented ||
        !event.clipboardData ||
        editor.read.view.isReadOnly()
      ) {
        return undefined;
      }
      const result = editor
        .plugin(BaseTablePlugin)
        .api.pasteCells(event.clipboardData);
      if (!result) return undefined;
      onPasteResult?.(result);
      return true;
    },
    copy: writeSelectedCells,
    cut: writeSelectedCells,
    compositionKeyDown: ({
      editor,
      event,
    }: {
      editor: Editor;
      event: KeyboardEvent;
    }) => {
      if (
        !editor.read.view.isReadOnly() &&
        !event.isComposing &&
        isImeProcessKey(event)
      ) {
        navigateTable(editor, event, event.key);
      }
    },
    keyDown: ({
      editor,
      event,
    }: Readonly<{ editor: Editor; event: KeyboardEvent }>) => {
      if (
        event.defaultPrevented ||
        editor.read.view.isReadOnly() ||
        event.isComposing ||
        ('nativeEvent' in event &&
          (event.nativeEvent as KeyboardEvent).isComposing)
      ) {
        return undefined;
      }
      const apple = usesAppleDOMHotkeys(event.currentTarget);
      const horizontal =
        event.key === 'ArrowLeft' || event.key === 'ArrowRight';
      const table = horizontal
        ? readActiveTableSelection(editor)?.table[0]
        : null;
      const rtl =
        table && isRtlDomElement(editor.api.dom.resolveDOMNode(table));
      const key = rtl
        ? event.key === 'ArrowLeft'
          ? 'ArrowRight'
          : 'ArrowLeft'
        : event.key;
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        (!event.shiftKey || key === 'Tab') &&
        (!event.altKey ||
          (apple && (key === 'ArrowUp' || key === 'ArrowDown'))) &&
        (key === 'Tab' ||
          key === 'Enter' ||
          key === 'Escape' ||
          horizontal ||
          key === 'ArrowUp' ||
          key === 'ArrowDown' ||
          isImeProcessKey(event))
      ) {
        const handled = navigateTable(editor, event, key);
        if (handled) {
          // native-override: keep the DOM caret at the table navigation target.
          event.preventDefault();
          event.stopPropagation();
        }
        return handled;
      }
      if (
        event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (key === 'ArrowUp' ||
          key === 'ArrowDown' ||
          key === 'ArrowLeft' ||
          key === 'ArrowRight')
      ) {
        const sel = editor.read.selection();
        let gridContext: {
          readonly anchorCell: readonly [number, number];
          readonly focusCell: readonly [number, number];
          readonly root?: string;
          readonly tableNode: TableElement;
          readonly tablePath: Path;
        } | null = null;
        if (sel?.kind === 'grid') {
          const tableNode = editor.read.node(sel.tablePath, sel.root);
          if (
            tableNode &&
            isElementNode(tableNode) &&
            tableNode.type === 'table' &&
            tableNode.children.length > 0
          ) {
            gridContext = {
              anchorCell: sel.anchorCell,
              focusCell: sel.focusCell,
              root: sel.root,
              tableNode: tableNode as TableElement,
              tablePath: sel.tablePath,
            };
          }
        } else if (sel?.kind === 'text' || sel?.kind === 'node') {
          const tableSel = readActiveTableSelection(editor);
          const isWholeTableBlockSel =
            sel.kind === 'node' &&
            tableSel !== null &&
            sel.paths.some((p) => PathApi.equals(p, tableSel.table[1]));
          if (
            tableSel &&
            !isWholeTableBlockSel &&
            tableSel.table[0].children.length > 0 &&
            (sel.kind === 'node' || tableSel.cells.length > 1)
          ) {
            const [tableNode, tablePath] = tableSel.table;
            const depth = tablePath.length;
            let anchorCellPath: Path | null = null;
            let focusCellPath: Path | null = null;
            for (const [cellNode, cellPath] of tableSel.cells) {
              const cellKey =
                editor.read.key(cellNode, tableSel.root) ??
                editor.read.key(cellPath, tableSel.root);
              if (cellKey === tableSel.anchor) anchorCellPath = cellPath;
              if (cellKey === tableSel.focus) focusCellPath = cellPath;
            }
            if (!anchorCellPath) {
              anchorCellPath = tableSel.cells[0]?.[1] ?? null;
            }
            if (!focusCellPath) {
              focusCellPath = tableSel.cells.at(-1)?.[1] ?? anchorCellPath;
            }
            if (
              anchorCellPath &&
              focusCellPath &&
              anchorCellPath.length >= depth + 2 &&
              focusCellPath.length >= depth + 2
            ) {
              const aRow = anchorCellPath[depth];
              const aCol = anchorCellPath[depth + 1];
              const fRow = focusCellPath[depth];
              const fCol = focusCellPath[depth + 1];
              if (
                aRow !== undefined &&
                aCol !== undefined &&
                fRow !== undefined &&
                fCol !== undefined
              ) {
                gridContext = {
                  anchorCell: [aRow, aCol],
                  focusCell: [fRow, fCol],
                  root: tableSel.root,
                  tableNode,
                  tablePath,
                };
              }
            }
          } else if (
            sel.kind === 'text' &&
            tableSel &&
            !isWholeTableBlockSel &&
            tableSel.table[0].children.length > 0 &&
            tableSel.cells.length === 1
          ) {
            const [tableNode, tablePath] = tableSel.table;
            const depth = tablePath.length;
            const onlyCellPath = tableSel.cells[0]?.[1];
            const rowIdx = onlyCellPath?.[depth];
            const colIdx = onlyCellPath?.[depth + 1];
            if (onlyCellPath && rowIdx !== undefined && colIdx !== undefined) {
              const movingForward = key === 'ArrowRight' || key === 'ArrowDown';
              const boundaryPt = movingForward
                ? editor.read.points.end(onlyCellPath, tableSel.root)
                : editor.read.points.start(onlyCellPath, tableSel.root);
              const atBoundary = Boolean(
                boundaryPt &&
                boundaryPt.offset === sel.focus.offset &&
                PathApi.equals(boundaryPt.path, sel.focus.path)
              );
              const dr = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
              const dc =
                key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
              const nextRow = rowIdx + dr;
              const targetRow =
                nextRow >= 0 && nextRow < tableNode.children.length
                  ? tableNode.children[nextRow]
                  : undefined;
              const nextCol = colIdx + dc;
              const hasAdjacentCell = Boolean(
                targetRow &&
                isElementNode(targetRow) &&
                nextCol >= 0 &&
                nextCol < targetRow.children.length &&
                (nextRow !== rowIdx || nextCol !== colIdx)
              );
              if (atBoundary && hasAdjacentCell) {
                gridContext = {
                  anchorCell: [rowIdx, colIdx],
                  focusCell: [rowIdx, colIdx],
                  root: tableSel.root,
                  tableNode,
                  tablePath,
                };
              }
            }
          }
        }
        if (gridContext) {
          const dr = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
          const dc = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
          const { anchorCell, focusCell, root, tableNode, tablePath } =
            gridContext;
          const nextRow = Math.max(
            0,
            Math.min(tableNode.children.length - 1, focusCell[0] + dr)
          );
          const targetRow = tableNode.children[nextRow];
          if (
            targetRow &&
            isElementNode(targetRow) &&
            targetRow.children.length > 0
          ) {
            const nextCol = Math.max(
              0,
              Math.min(targetRow.children.length - 1, focusCell[1] + dc)
            );
            if (nextRow !== focusCell[0] || nextCol !== focusCell[1]) {
              const anchorRow = anchorCell[0];
              const anchorCol = anchorCell[1];
              const anchorPath: Path = [...tablePath, anchorRow, anchorCol];
              const focusPath: Path = [...tablePath, nextRow, nextCol];
              const paths = expandRectangularCellPaths(
                tableNode,
                tablePath,
                anchorRow,
                anchorCol,
                nextRow,
                nextCol
              );
              if (paths.length > 0) {
                const nextSel = buildGridSelection(
                  tablePath,
                  paths,
                  anchorPath,
                  focusPath,
                  root
                );
                editor.tx(
                  (tx) => {
                    tx.setSelection(nextSel);
                  },
                  { origin: 'table:selection', save: false }
                );
                const editable =
                  (editor.api?.dom?.editable?.() as
                    | HTMLElement
                    | null
                    | undefined) ?? null;
                clearNativeSelectionPreservingFocus(editable);
              }
            }
            // native-override: extend multi-cell table grid selection on Shift+Arrow instead of native text selection
            event.preventDefault();
            event.stopPropagation();
            return true;
          }
        }
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key.toLowerCase() === 'c' || event.key.toLowerCase() === 'x')
      ) {
        const selected = readActiveTableSelection(editor);
        if (selected?.rectangular && selected.cells.length > 1) {
          const gridPaths = selected.cells
            .map(([, path]) => path)
            .sort(PathApi.compare);
          const editable =
            (editor.api?.dom?.editable?.() as HTMLElement | null | undefined) ??
            null;
          const doc = editable?.ownerDocument ?? null;
          const win = doc?.defaultView ?? null;
          const winSel = win?.getSelection?.() ?? null;
          if (
            editable &&
            doc &&
            editable.contains(doc.activeElement) &&
            winSel &&
            winSel.isCollapsed
          ) {
            const firstPath = gridPaths[0];
            const lastPath = gridPaths.at(-1);
            let firstCellEl =
              firstPath !== undefined
                ? (editor.api?.dom?.resolveDOMNode?.(
                    editor.read.node(firstPath, selected.root)
                  ) as HTMLElement | null | undefined)
                : null;
            let lastCellEl =
              lastPath !== undefined
                ? (editor.api?.dom?.resolveDOMNode?.(
                    editor.read.node(lastPath, selected.root)
                  ) as HTMLElement | null | undefined)
                : null;
            if (!firstCellEl || !lastCellEl) {
              const selectedEls = editable.querySelectorAll<HTMLElement>(
                '[data-table-cell-selected="true"]'
              );
              firstCellEl ??= selectedEls[0] ?? null;
              lastCellEl ??=
                selectedEls.length > 0
                  ? selectedEls.item(selectedEls.length - 1)
                  : null;
            }
            if (firstCellEl && lastCellEl) {
              try {
                const domRange = doc.createRange();
                domRange.setStart(firstCellEl, 0);
                domRange.setEnd(lastCellEl, lastCellEl.childNodes.length);
                writeDOMSelectionRange(winSel, domRange);

                let cleaned = false;
                const cleanup = () => {
                  if (cleaned) return;
                  cleaned = true;
                  doc.removeEventListener('copy', onClipDone, false);
                  doc.removeEventListener('cut', onClipDone, false);
                  doc.removeEventListener('keyup', cleanup, true);
                  clearTimeout(timer);
                  if (
                    winSel.anchorNode === domRange.startContainer &&
                    winSel.anchorOffset === domRange.startOffset &&
                    winSel.focusNode === domRange.endContainer &&
                    winSel.focusOffset === domRange.endOffset
                  ) {
                    clearNativeSelectionPreservingFocus(editable);
                  }
                };
                const onClipDone = () => {
                  cleanup();
                };
                const timer = setTimeout(cleanup, 150);
                doc.addEventListener('copy', onClipDone, false);
                doc.addEventListener('cut', onClipDone, false);
                doc.addEventListener('keyup', cleanup, true);
              } catch {
                // Ignore disconnected range errors.
              }
            }
          }
        }
      }
      if (
        !event.altKey &&
        !event.shiftKey &&
        (apple ? event.metaKey : event.ctrlKey) &&
        event.key.toLowerCase() === 'a' &&
        selectAllInTable(editor)
      ) {
        // native-override: progressive table select-all selects table cells instead of the entire document
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      return undefined;
    },
  },
});

type TableNodeKey = NodeKey | string;

/** Pointer coordinates and target captured when entering a table overlay. */
export type TableOverlayInitialPointer = Readonly<{
  buttons: number;
  clientX: number;
  clientY: number;
  pointerType: string;
  target: Element;
}>;

/** Active table element, DOM nodes, and hover metadata for table overlays. */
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

/** DOM table and wrapper references identifying a rendered table node. */
export type TableOverlayDomTarget = Readonly<{
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

/** State describing the hovered or selected table overlay and busy lock. */
export type TableActiveOverlayState = Readonly<{
  active: TableOverlayTarget | null;
  authoredPreview: boolean;
  selectedCellCount: number;
  selectedTableKey: NodeKey | null;
  separateSelectedToolbar: TableOverlayDomTarget | null;
  setBusy: (busy: boolean) => void;
}>;

/** Vertical page slice bounds used to position controls on split paged tables. */
export type TablePageSlice = Readonly<{
  height: number;
  id: string;
  top: number;
}>;

/** Preview axis and delta shown while dragging to add rows or columns. */
export type TableControlsExtendPreview = Readonly<{
  axis: 'column' | 'row';
  delta: number;
}>;

/** Resolved column, row, and grip coordinates for placed table handles. */
export type TableControlsPlaced = Readonly<{
  colIndex: number;
  columnX: number;
  gripCol: number;
  gripRow: number;
  rowIndex: number;
}>;

/** Anchor cell key and column offset for a table column or row menu. */
export type TableControlsAxisAnchor = Readonly<{
  colOffset: number;
  key: NodeKey;
}>;

/** Event payload emitted when a table column handle is clicked. */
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

/** Props, drag indicators, and resize handles returned by table surface controls. */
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

/** Enabled capabilities and anchor state for the active table column menu. */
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

/** Enabled capabilities and header flags for the active table row menu. */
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

/** Command handlers for modifying, moving, or styling a table column. */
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

/** Command handlers for modifying, moving, or styling a table row. */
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

/** Options configuring table overlay controls, sorting, and DOM references. */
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

/** Row and column menus, actions, and handle state returned by useTableSurface. */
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

/** Dismissal flag and target-containment check for a table toolbar. */
export type TableToolbarDismissalState = Readonly<{
  dismiss: () => void;
  dismissed: boolean;
  isInsideTarget: (target: Element) => boolean;
}>;

/** Options controlling open state and refs for a table floating toolbar. */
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

/** Visibility flags returned by the table floating toolbar hook. */
export type TableFloatingToolbarResult = Readonly<{
  isOpen: boolean;
  showContent: boolean;
  singleCell: boolean;
}>;

/** Options scoping table toolbar capability checks to a table or cell mode. */
export type TableToolbarStateOptions = Readonly<{
  singleCell?: boolean;
  tableNodeKey?: TableNodeKey;
}>;

/** Read-only capability flags and state powering table toolbar controls. */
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

/** Bounds and axis locks configuring the table split-cell controls. */
export type TableSplitCellOptions = Readonly<{
  columnsLocked?: boolean;
  max?: number;
  onSplit?: () => void;
  rowsLocked?: boolean;
}>;

/** Row/column counters and apply handlers returned by useTableSplitCell. */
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

type PassiveTableRemountListener = (force: boolean) => void;

const PASSIVE_TABLE_REMOUNT_LISTENERS = new WeakMap<
  Editor,
  Set<PassiveTableRemountListener>
>();
const PASSIVE_TABLE_DOM_LISTENERS = new WeakMap<
  Editor,
  Map<string, Set<() => void>>
>();
const PASSIVE_TABLE_ANY_DOM_LISTENERS = new WeakMap<Editor, Set<() => void>>();
const PENDING_PASSIVE_TABLE_REMOUNT = new WeakSet<Editor>();

function subscribePassiveTableRemount(
  editor: Editor,
  listener: PassiveTableRemountListener
): () => void {
  let listeners = PASSIVE_TABLE_REMOUNT_LISTENERS.get(editor);
  if (!listeners) {
    listeners = new Set();
    PASSIVE_TABLE_REMOUNT_LISTENERS.set(editor, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (listeners && listeners.size === 0) {
      PASSIVE_TABLE_REMOUNT_LISTENERS.delete(editor);
    }
  };
}

function subscribePassiveTableDomMount(
  editor: Editor,
  tableNodeKey: NodeKey,
  listener: () => void
): () => void {
  const keyStr = String(tableNodeKey);
  let byKey = PASSIVE_TABLE_DOM_LISTENERS.get(editor);
  if (!byKey) {
    byKey = new Map();
    PASSIVE_TABLE_DOM_LISTENERS.set(editor, byKey);
  }
  let listeners = byKey.get(keyStr);
  if (!listeners) {
    listeners = new Set();
    byKey.set(keyStr, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (listeners && listeners.size === 0) {
      byKey?.delete(keyStr);
      if (byKey && byKey.size === 0) {
        PASSIVE_TABLE_DOM_LISTENERS.delete(editor);
      }
    }
  };
}

function subscribeAnyPassiveTableDomMount(
  editor: Editor,
  listener: () => void
): () => void {
  let listeners = PASSIVE_TABLE_ANY_DOM_LISTENERS.get(editor);
  if (!listeners) {
    listeners = new Set();
    PASSIVE_TABLE_ANY_DOM_LISTENERS.set(editor, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (listeners && listeners.size === 0) {
      PASSIVE_TABLE_ANY_DOM_LISTENERS.delete(editor);
    }
  };
}

function notifyAnyPassiveTableDomMount(editor: Editor): void {
  const listeners = PASSIVE_TABLE_ANY_DOM_LISTENERS.get(editor);
  if (!listeners || listeners.size === 0) return;
  for (const listener of listeners) {
    listener();
  }
}

function notifyPassiveTableDomMount(
  editor: Editor,
  tableNodeKey: NodeKey
): void {
  const listeners = PASSIVE_TABLE_DOM_LISTENERS.get(editor)?.get(
    String(tableNodeKey)
  );
  if (listeners && listeners.size > 0) {
    for (const listener of listeners) {
      listener();
    }
  }
  notifyAnyPassiveTableDomMount(editor);
}

function notifyAllPassiveTableDomMounts(editor: Editor): void {
  const byKey = PASSIVE_TABLE_DOM_LISTENERS.get(editor);
  if (byKey && byKey.size > 0) {
    for (const listeners of byKey.values()) {
      for (const listener of listeners) {
        listener();
      }
    }
  }
  notifyAnyPassiveTableDomMount(editor);
}

function notifyPassiveTableRemount(editor: Editor, force = true): void {
  const listeners = PASSIVE_TABLE_REMOUNT_LISTENERS.get(editor);
  if (listeners && listeners.size > 0) {
    for (const listener of listeners) {
      listener(force);
    }
  }
  notifyAllPassiveTableDomMounts(editor);
}

function readAuthoredViewState(editor: Editor | null | undefined): {
  readonly authoredPreview: boolean;
  readonly previewMode: string | null;
  readonly suggesting: boolean;
} {
  if (!editor) {
    return { authoredPreview: false, previewMode: null, suggesting: false };
  }
  try {
    const authoredPlugin = editor.plugin({ key: 'authored' }) as {
      readonly api?: { readonly view?: () => unknown };
      readonly installed?: boolean;
      readonly read?: { readonly view?: () => unknown };
    };
    if (!authoredPlugin?.installed) {
      return { authoredPreview: false, previewMode: null, suggesting: false };
    }
    const authoredView =
      authoredPlugin.read?.view?.() ?? authoredPlugin.api?.view?.() ?? null;
    if (typeof authoredView !== 'object' || authoredView === null) {
      return { authoredPreview: false, previewMode: null, suggesting: false };
    }
    const previewVal =
      'preview' in authoredView
        ? (authoredView as { readonly preview?: unknown }).preview
        : undefined;
    const previewMode =
      typeof previewVal === 'string' && previewVal.length > 0
        ? previewVal
        : null;
    const authoredPreview = previewMode !== null;
    const intentVal =
      !authoredPreview && 'intent' in authoredView
        ? (authoredView as { readonly intent?: unknown }).intent
        : undefined;
    return {
      authoredPreview,
      previewMode,
      suggesting: intentVal === 'propose',
    };
  } catch {
    return { authoredPreview: false, previewMode: null, suggesting: false };
  }
}

function resolveDisplayTableColumnWidths(
  element: TableElement | null | undefined,
  editor?: Editor | null,
  previewModeOverride?: string | null
): readonly number[] | undefined {
  if (!element) return undefined;
  const stored = element.columnWidths ?? element.colSizes;
  const renderedColumnCount =
    getLogicalFirstRowColumnCount(element) || TableMap.get(element).width;
  const previewMode =
    previewModeOverride !== undefined
      ? previewModeOverride
      : readAuthoredViewState(editor).previewMode;
  if (previewMode !== 'accepted') {
    const beforeWidths = getPendingColumnWidthsBefore(
      element,
      renderedColumnCount
    );
    if (
      beforeWidths &&
      (renderedColumnCount <= 0 ||
        beforeWidths.length === renderedColumnCount) &&
      (!stored ||
        stored.length < renderedColumnCount ||
        beforeWidths.length === renderedColumnCount)
    ) {
      return beforeWidths;
    }
  }
  return stored?.every((width): width is number => width !== null)
    ? stored
    : undefined;
}

function sameWidthArrays(
  left: readonly number[] | undefined,
  right: readonly number[] | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function syncPassiveTableColumnWidths(
  tableEl: HTMLTableElement,
  wrapperEl: HTMLDivElement,
  element: TableElement,
  resolvedWidths: readonly number[],
  defaultTableWidth: number | null,
  previewWidths?: ReadonlyMap<number, number>,
  editor?: Editor | null
): void {
  const rawColumnWidths = resolveDisplayTableColumnWidths(element, editor);
  const colCount = resolvedWidths.length;
  const explicitWidths =
    colCount > 0
      ? resolvedWidths.map((resolvedWidth, index) => {
          const preview = previewWidths?.get(index);
          if (typeof preview === 'number' && preview > 0) return preview;
          if (defaultTableWidth !== null) return resolvedWidth;
          return typeof rawColumnWidths?.[index] === 'number' &&
            rawColumnWidths[index] > 0
            ? rawColumnWidths[index]
            : null;
        })
      : [];
  const hasAnyExplicit = explicitWidths.some((width) => width !== null);
  const existingColgroup = tableEl.querySelector<HTMLTableColElement>(
    ':scope > colgroup[data-table-passive-colgroup="true"]'
  );

  if (!hasAnyExplicit) {
    existingColgroup?.remove();
    tableEl.style.width = '';
    tableEl.style.minWidth = '';
    wrapperEl.removeAttribute('data-table-fit-width');
    return;
  }

  let colgroup: HTMLElement | null = existingColgroup;
  if (!colgroup) {
    colgroup = tableEl.ownerDocument.createElement('colgroup');
    colgroup.setAttribute('data-editor-root-chrome-ignore', 'true');
    colgroup.setAttribute('data-table-passive-colgroup', 'true');
    tableEl.prepend(colgroup);
  }
  while (colgroup.children.length < colCount) {
    colgroup.append(tableEl.ownerDocument.createElement('col'));
  }
  while (colgroup.children.length > colCount) {
    colgroup.lastElementChild?.remove();
  }

  let totalWidth = 0;
  let allExplicit = colCount > 0;
  for (let index = 0; index < colCount; index += 1) {
    const col = colgroup.children[index] as HTMLElement | undefined;
    const width = explicitWidths[index] ?? null;
    if (!col) continue;
    if (width !== null) {
      totalWidth += width;
      col.style.width = `${width}px`;
      col.style.minWidth = `${width}px`;
      col.style.maxWidth = `${width}px`;
    } else {
      allExplicit = false;
      col.style.width = '';
      col.style.minWidth = '';
      col.style.maxWidth = '';
    }
  }

  const expanded = element.layout === 'wide' || element.layout === 'full';
  tableEl.style.minWidth = expanded ? '100%' : '';
  tableEl.style.width = allExplicit ? `${totalWidth}px` : '100%';
  if (allExplicit && !expanded) {
    wrapperEl.setAttribute('data-table-fit-width', 'true');
  } else {
    wrapperEl.removeAttribute('data-table-fit-width');
  }
}

function getLogicalFirstRowColumnCount(element: TableElement): number {
  const firstRow = element.children[0];
  if (!firstRow || !isElementNode(firstRow)) return 0;
  let count = 0;
  for (const cell of firstRow.children) {
    if (!isElementNode(cell)) continue;
    const raw = (cell as { readonly colSpan?: unknown }).colSpan;
    count +=
      typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 1;
  }
  return count;
}

function sameTableOwnPropsExceptChildren(
  left: Record<string, unknown>,
  right: Record<string, unknown>
): boolean {
  let leftCount = 0;
  for (const key in left) {
    if (key === 'children' || !Object.hasOwn(left, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(right, key)) return false;
    const lv = left[key];
    const rv = right[key];
    if (lv !== rv) {
      if (
        Array.isArray(lv) &&
        Array.isArray(rv) &&
        lv.length === rv.length &&
        lv.every((v, i) => v === rv[i])
      ) {
        continue;
      }
      return false;
    }
  }
  let rightCount = 0;
  for (const key in right) {
    if (key === 'children' || !Object.hasOwn(right, key)) continue;
    rightCount += 1;
    if (rightCount > leftCount) return false;
  }
  return leftCount === rightCount;
}

function sameTableSummary(
  left: TableElement | null | undefined,
  right: TableElement | null | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.children.length !== right.children.length) return false;
  if (!sameTableOwnPropsExceptChildren(left, right)) {
    return false;
  }
  for (let r = 0; r < left.children.length; r += 1) {
    const leftRow = left.children[r];
    const rightRow = right.children[r];
    if (leftRow === rightRow) continue;
    if (!isElementNode(leftRow) || !isElementNode(rightRow)) return false;
    if (leftRow.children.length !== rightRow.children.length) return false;
    if (
      (leftRow as { readonly authored?: unknown }).authored !==
      (rightRow as { readonly authored?: unknown }).authored
    ) {
      return false;
    }
    for (let c = 0; c < leftRow.children.length; c += 1) {
      const leftCell = leftRow.children[c];
      const rightCell = rightRow.children[c];
      if (leftCell === rightCell) continue;
      if (!isElementNode(leftCell) || !isElementNode(rightCell)) return false;
      if (
        leftCell.type !== rightCell.type ||
        (leftCell as TableCellElement).colSpan !==
          (rightCell as TableCellElement).colSpan ||
        (leftCell as TableCellElement).rowSpan !==
          (rightCell as TableCellElement).rowSpan ||
        (leftCell as { readonly authored?: unknown }).authored !==
          (rightCell as { readonly authored?: unknown }).authored
      ) {
        return false;
      }
    }
  }
  return true;
}

function syncPassiveTableDom(
  tableEl: HTMLTableElement,
  element?: TableElement,
  editor?: Editor | null
): void {
  const widths = resolveDisplayTableColumnWidths(element, editor);
  if (Array.isArray(widths) && widths.length > 0) {
    tableEl.dataset.tableColCount = String(widths.length);
  }
}

/** Binds a passive table DOM element to synchronize layout attributes with the model. */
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
  syncPassiveTableDom(tableEl, element, editor);

  const wrapperEl = tableEl.parentElement;
  if (!(wrapperEl instanceof HTMLDivElement)) return;
  const hostEl =
    wrapperEl.closest<HTMLElement>('[data-editor-node-key]') ??
    wrapperEl.closest<HTMLElement>('[data-widget-key]');
  const tableNodeKey =
    editor.read.key(element) ??
    ((hostEl?.getAttribute('data-editor-node-key') ??
      hostEl?.getAttribute('data-widget-key')) as NodeKey | null);

  if (tableNodeKey) {
    if (hostEl && editor.api?.dom?.resolveDOMNode?.(element) === hostEl) {
      notifyPassiveTableDomMount(editor, tableNodeKey);
    } else {
      queueMicrotask(() => {
        notifyPassiveTableDomMount(editor, tableNodeKey);
      });
    }
  }

  try {
    const tablePlugin = editor.plugin(TablePlugin);
    const rawDefaultWidth = (
      tablePlugin.store?.get?.() as
        | Readonly<{ defaultTableWidth?: number | null }>
        | undefined
    )?.defaultTableWidth;
    const defaultTableWidth =
      typeof rawDefaultWidth === 'number' ? rawDefaultWidth : null;
    const displayWidths = resolveDisplayTableColumnWidths(element, editor);
    const hasStoredWidths = Boolean(
      displayWidths?.some((width) => typeof width === 'number' && width > 0)
    );
    const hasExistingColgroup = Boolean(
      tableEl.querySelector(
        ':scope > colgroup[data-table-passive-colgroup="true"]'
      )
    );
    if (
      hasStoredWidths ||
      defaultTableWidth !== null ||
      hasExistingColgroup ||
      Boolean(element.layout)
    ) {
      const resolvedWidths =
        displayWidths && displayWidths.length > 0
          ? displayWidths
          : (tablePlugin.api?.columnWidths?.(element) ?? []);
      syncPassiveTableColumnWidths(
        tableEl,
        wrapperEl,
        element,
        resolvedWidths,
        defaultTableWidth,
        undefined,
        editor
      );
    }
  } catch {
    // Ignore when TablePlugin is not installed on the editor.
  }
}

/** Schedules a passive DOM synchronization pass for a table element or editor. */
export function schedulePassiveTableSync(
  target: Editor | HTMLElement | null
): void {
  if (!target) return;
  if (target instanceof HTMLElement) {
    if (target instanceof HTMLTableElement) {
      syncPassiveTableDom(target);
    }
    return;
  }
  if (
    PENDING_PASSIVE_TABLE_REMOUNT.has(target) ||
    (!PASSIVE_TABLE_REMOUNT_LISTENERS.has(target) &&
      !PASSIVE_TABLE_DOM_LISTENERS.has(target) &&
      !PASSIVE_TABLE_ANY_DOM_LISTENERS.has(target) &&
      !PASSIVE_TABLE_ELEMENTS.has(target))
  ) {
    return;
  }
  PENDING_PASSIVE_TABLE_REMOUNT.add(target);
  queueMicrotask(() => {
    PENDING_PASSIVE_TABLE_REMOUNT.delete(target);
    const entries = PASSIVE_TABLE_ELEMENTS.get(target);
    if (entries) {
      for (const entry of entries) {
        syncPassiveTableDom(entry.tableEl, entry.element, target);
      }
    }
    notifyPassiveTableRemount(target, false);
  });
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
  if (sel.kind === 'grid') {
    return [...sel.tablePath, sel.anchorCell[0], sel.anchorCell[1]];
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

function containsTableElement(nodes: readonly unknown[]): boolean {
  for (const n of nodes) {
    if (!isElementNode(n)) continue;
    if (n.type === 'table') return true;
    if (n.children.length > 0 && containsTableElement(n.children)) return true;
  }
  return false;
}

/** Returns whether the current document contains at least one table block. */
export function useHasTables(): boolean {
  return useEditorSelector((ed) => containsTableElement(ed.read.children()), {
    dependsOn: ['structure', 'replace'],
  });
}

function useTableCommitVersion(
  editor: Editor | null,
  kinds: readonly string[]
): number {
  const versionRef = useRef(0);
  const kindsRef = useRef(kinds);
  useIsomorphicLayoutEffect(() => {
    kindsRef.current = kinds;
  }, [kinds]);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return NOOP_UNSUB;
      return editor.subscribeCommit(({ changed }) => {
        if (changed.hasAny(...kindsRef.current)) {
          versionRef.current += 1;
          onStoreChange();
        }
      });
    },
    [editor]
  );

  const getSnapshot = () => versionRef.current;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function escapeTableAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function resolvePassiveTableDom(
  editor: Editor,
  tableNodeKey: NodeKey,
  rootHint: HTMLElement | null
): Readonly<{
  tableEl: HTMLTableElement;
  wrapperEl: HTMLDivElement;
}> | null {
  if (typeof HTMLElement === 'undefined') return null;
  const entry = findTablePathByKeyOrElement(editor, tableNodeKey);
  const tableNode = entry?.[0] ?? null;
  const tablePath = entry?.[1] ?? null;

  const extractFromHost = (
    candidate: HTMLElement | null | undefined
  ): Readonly<{
    tableEl: HTMLTableElement;
    wrapperEl: HTMLDivElement;
  }> | null => {
    if (!(candidate instanceof HTMLElement) || !candidate.isConnected) {
      return null;
    }
    const wrapperEl =
      candidate.querySelector<HTMLDivElement>('[data-table-wrapper="true"]') ??
      candidate.closest<HTMLDivElement>('[data-table-wrapper="true"]');
    const tableEl =
      wrapperEl?.querySelector<HTMLTableElement>(
        ':scope > table[data-table-passive="true"]'
      ) ?? wrapperEl?.querySelector<HTMLTableElement>(':scope > table');
    if (wrapperEl && tableEl && wrapperEl.isConnected && tableEl.isConnected) {
      return { tableEl, wrapperEl };
    }
    return null;
  };

  const candidates = [
    tableNode ? editor.api?.dom?.resolveDOMNode?.(tableNode) : null,
    editor.api?.dom?.resolveDOMNode?.(tableNodeKey),
    tablePath ? editor.api?.dom?.resolveDOMNode?.(tablePath) : null,
  ];
  for (const candidate of candidates) {
    const resolved = extractFromHost(candidate);
    if (resolved) return resolved;
  }

  const root =
    rootHint ??
    editor.api?.dom?.root?.() ??
    editor.api?.dom?.editable?.() ??
    null;
  if (root) {
    const escaped = escapeTableAttrValue(String(tableNodeKey));
    const resolved =
      extractFromHost(
        root.querySelector<HTMLElement>(`[data-editor-node-key="${escaped}"]`)
      ) ??
      extractFromHost(
        root.querySelector<HTMLElement>(`[data-widget-key="${escaped}"]`)
      );
    if (resolved) return resolved;
  }

  const bound = PASSIVE_TABLE_ELEMENTS.get(editor);
  if (bound) {
    const targetKeyStr = String(tableNodeKey);
    for (const item of bound) {
      if (!item.tableEl.isConnected) continue;
      if (
        (tableNode && item.element === tableNode) ||
        String(editor.read.key(item.element)) === targetKeyStr
      ) {
        const wrapperEl = item.tableEl.closest<HTMLDivElement>(
          '[data-table-wrapper="true"]'
        );
        if (wrapperEl && wrapperEl.isConnected) {
          return { tableEl: item.tableEl, wrapperEl };
        }
      }
    }
  }

  return null;
}

const GET_NULL_OVERLAY = () => null;
const NOOP_UNSUB = () => {};

function usePassiveTableDom(
  editor: Editor | null,
  tableNodeKey: NodeKey | null,
  rootHint: HTMLElement | null
): TableOverlayDomTarget | null {
  const snapshotRef = useRef<TableOverlayDomTarget | null>(null);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !tableNodeKey) return NOOP_UNSUB;
      const stopCommit = editor.subscribeCommit(({ changed }) => {
        if (!changed.hasAny('structure', 'replace')) return;
        onStoreChange();
      });
      const stopRemount = subscribePassiveTableDomMount(
        editor,
        tableNodeKey,
        onStoreChange
      );
      return () => {
        stopCommit();
        stopRemount();
      };
    },
    [editor, tableNodeKey]
  );

  const getSnapshot = () => {
    if (!editor || !tableNodeKey) {
      snapshotRef.current = null;
      return null;
    }
    const resolved = resolvePassiveTableDom(editor, tableNodeKey, rootHint);
    if (!resolved) {
      snapshotRef.current = null;
      return null;
    }
    const prev = snapshotRef.current;
    if (
      prev &&
      prev.tableNodeKey === tableNodeKey &&
      prev.tableEl === resolved.tableEl &&
      prev.wrapperEl === resolved.wrapperEl
    ) {
      return prev;
    }
    const next: TableOverlayDomTarget = {
      tableEl: resolved.tableEl,
      tableNodeKey,
      wrapperEl: resolved.wrapperEl,
    };
    snapshotRef.current = next;
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL_OVERLAY);
}

/** Tracks the active hovered or selected table overlay target in the editor. */
export function useTableActiveOverlay(): TableActiveOverlayState {
  const editor = useOptionalEditor();
  const editableRoot = useEditorEditableElement();

  const {
    authoredPreview,
    defaultTableWidth,
    selectedCellCount,
    selectedTableKey,
  } = useEditorSelector(
    (ed) => {
      const nextAuthoredPreview = readAuthoredViewState(ed).authoredPreview;

      let nextDefaultWidth: number | null = null;
      try {
        const raw = (
          ed.plugin(TablePlugin).store?.get?.() as
            | Readonly<{ defaultTableWidth?: number | null }>
            | undefined
        )?.defaultTableWidth;
        nextDefaultWidth = typeof raw === 'number' ? raw : null;
      } catch {
        nextDefaultWidth = null;
      }

      const loc = resolveTableLocation(ed);
      if (!loc || !loc.tableKey) {
        return {
          authoredPreview: nextAuthoredPreview,
          defaultTableWidth: nextDefaultWidth,
          selectedCellCount: 0,
          selectedTableKey: null as NodeKey | null,
        };
      }

      let cellCount = 1;
      const sel = ed.read.selection();
      if (sel && 'paths' in sel && Array.isArray(sel.paths)) {
        cellCount = sel.paths.length;
      } else {
        try {
          const tableSel = (
            ed.plugin(TablePlugin).read as {
              readonly selection?: () => {
                readonly cells?: readonly unknown[];
              } | null;
            }
          )?.selection?.();
          if (tableSel?.cells && tableSel.cells.length > 0) {
            cellCount = tableSel.cells.length;
          }
        } catch {
          // Keep default count of 1.
        }
      }

      return {
        authoredPreview: nextAuthoredPreview,
        defaultTableWidth: nextDefaultWidth,
        selectedCellCount: cellCount,
        selectedTableKey: loc.tableKey,
      };
    },
    {
      dependsOn: ['selection', 'structure', 'authored', 'configuration'],
      equalityFn: (left, right) =>
        left.authoredPreview === right.authoredPreview &&
        left.defaultTableWidth === right.defaultTableWidth &&
        left.selectedCellCount === right.selectedCellCount &&
        left.selectedTableKey === right.selectedTableKey,
    }
  );

  const [hovered, setHovered] = useState<Readonly<{
    initialHoveredRowKey: NodeKey | null;
    initialPointer: TableOverlayInitialPointer | null;
    tableEl: HTMLTableElement;
    tableNodeKey: NodeKey;
    wrapperEl: HTMLDivElement;
  }> | null>(null);
  const hoverClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);
  const clearWhenIdleRef = useRef(false);

  const selectedLive = usePassiveTableDom(
    editor,
    selectedTableKey,
    editableRoot
  );
  const hoveredDom = usePassiveTableDom(
    editor,
    hovered?.tableNodeKey ?? null,
    editableRoot
  );

  const cancelHoverClear = useCallback(() => {
    clearWhenIdleRef.current = false;
    if (hoverClearTimerRef.current !== null) {
      clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
  }, []);

  const scheduleHoverClear = useCallback(() => {
    if (busyRef.current) {
      clearWhenIdleRef.current = true;
      return;
    }
    if (hoverClearTimerRef.current !== null) return;
    hoverClearTimerRef.current = setTimeout(() => {
      hoverClearTimerRef.current = null;
      if (busyRef.current) {
        clearWhenIdleRef.current = true;
        return;
      }
      setHovered((prev) => (prev === null ? prev : null));
    }, 200);
  }, []);

  const setBusy = useCallback(
    (busy: boolean) => {
      busyRef.current = busy;
      if (!busy && clearWhenIdleRef.current) {
        clearWhenIdleRef.current = false;
        scheduleHoverClear();
      }
    },
    [scheduleHoverClear]
  );

  useLayoutEffect(() => {
    if (!editor) return undefined;
    const root =
      editableRoot ??
      editor.api?.dom?.root?.() ??
      editor.api?.dom?.editable?.() ??
      null;
    if (!root) return undefined;

    const syncedTableState = new WeakMap<
      HTMLTableElement,
      Readonly<{
        authoredPreview: boolean;
        colCount: number;
        columnWidths: readonly number[] | undefined;
        defaultTableWidth: number | null;
        element: TableElement;
        layout: TableElement['layout'];
        wrapperEl: HTMLDivElement;
      }>
    >();

    const syncTables = (force = false) => {
      const liveTables = root.getElementsByTagName('table');
      if (liveTables.length === 0) return;

      let tableApi:
        | { readonly columnWidths?: (el: TableElement) => readonly number[] }
        | undefined;
      try {
        tableApi = editor.plugin(TablePlugin).api;
      } catch {
        tableApi = undefined;
      }

      for (const tableEl of liveTables) {
        if (tableEl.getAttribute('data-table-passive') !== 'true') continue;
        const wrapperEl = tableEl.closest<HTMLDivElement>(
          '[data-table-wrapper="true"]'
        );
        const hostEl =
          wrapperEl?.closest<HTMLElement>('[data-editor-node-key]') ??
          wrapperEl?.closest<HTMLElement>('[data-widget-key]');
        const tableNodeKey = (hostEl?.getAttribute('data-editor-node-key') ??
          hostEl?.getAttribute('data-widget-key')) as NodeKey | null;
        if (!wrapperEl || !tableNodeKey) continue;

        const element = findTablePathByKeyOrElement(editor, tableNodeKey)?.[0];
        if (!element) continue;

        const displayWidths = resolveDisplayTableColumnWidths(element, editor);
        const prevSynced = syncedTableState.get(tableEl);
        if (
          !force &&
          prevSynced &&
          prevSynced.element === element &&
          prevSynced.authoredPreview === authoredPreview &&
          prevSynced.defaultTableWidth === defaultTableWidth &&
          prevSynced.wrapperEl === wrapperEl
        ) {
          continue;
        }

        const colCount = getLogicalFirstRowColumnCount(element);
        if (
          !force &&
          prevSynced &&
          sameWidthArrays(prevSynced.columnWidths, displayWidths) &&
          prevSynced.authoredPreview === authoredPreview &&
          prevSynced.colCount === colCount &&
          prevSynced.layout === element.layout &&
          prevSynced.defaultTableWidth === defaultTableWidth &&
          prevSynced.wrapperEl === wrapperEl
        ) {
          syncedTableState.set(tableEl, { ...prevSynced, element });
          continue;
        }

        const hasStoredWidths = Boolean(
          displayWidths?.some((width) => typeof width === 'number' && width > 0)
        );
        const hasExistingColgroup = Boolean(
          tableEl.querySelector(
            ':scope > colgroup[data-table-passive-colgroup="true"]'
          )
        );
        if (
          !hasStoredWidths &&
          defaultTableWidth === null &&
          !hasExistingColgroup &&
          !element.layout
        ) {
          syncedTableState.set(tableEl, {
            authoredPreview,
            colCount,
            columnWidths: displayWidths,
            defaultTableWidth,
            element,
            layout: element.layout,
            wrapperEl,
          });
          continue;
        }

        const resolvedWidths =
          displayWidths && displayWidths.length > 0
            ? displayWidths
            : (tableApi?.columnWidths?.(element) ?? []);
        syncPassiveTableColumnWidths(
          tableEl,
          wrapperEl,
          element,
          resolvedWidths,
          defaultTableWidth,
          undefined,
          editor
        );
        syncedTableState.set(tableEl, {
          authoredPreview,
          colCount,
          columnWidths: displayWidths,
          defaultTableWidth,
          element,
          layout: element.layout,
          wrapperEl,
        });
      }
    };

    syncTables();
    const stopCommit = editor.subscribeCommit(({ changed }) => {
      if (
        !changed.has('document') ||
        (!changed.has('structure') && !changed.has('properties'))
      ) {
        return;
      }
      syncTables();
    });
    const stopRemount = subscribePassiveTableRemount(editor, (force) => {
      syncTables(force);
    });
    const onPagedRemount = () => {
      syncTables(true);
      notifyAllPassiveTableDomMounts(editor);
    };
    root.addEventListener('editor-dom-freeze-change', onPagedRemount);

    return () => {
      stopCommit();
      stopRemount();
      root.removeEventListener('editor-dom-freeze-change', onPagedRemount);
    };
  }, [authoredPreview, defaultTableWidth, editableRoot, editor]);

  const hoveredRef = useRef(hovered);
  useIsomorphicLayoutEffect(() => {
    hoveredRef.current = hovered;
  }, [hovered]);

  useEffect(() => {
    if (!editor) return undefined;
    const root =
      editableRoot ??
      editor.api?.dom?.root?.() ??
      editor.api?.dom?.editable?.() ??
      null;
    if (!root) return undefined;

    const activateHoveredTable = (
      tableEl: HTMLTableElement,
      target: Element,
      initialPointer: TableOverlayInitialPointer
    ) => {
      const wrapperEl = tableEl.closest<HTMLDivElement>(
        '[data-table-wrapper="true"]'
      );
      const hostEl =
        wrapperEl?.closest<HTMLElement>('[data-editor-node-key]') ??
        wrapperEl?.closest<HTMLElement>('[data-widget-key]');
      const rawKey =
        hostEl?.getAttribute('data-editor-node-key') ??
        hostEl?.getAttribute('data-widget-key');
      if (!wrapperEl || !rawKey) return;
      const resolvedEntry = findTablePathByKeyOrElement(editor, rawKey);
      const tableNodeKey =
        (resolvedEntry ? editor.read.key(resolvedEntry[1]) : null) ?? rawKey;

      cancelHoverClear();
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key], tr[data-node-key]'
      );
      const initialHoveredRowKey =
        rowEl && tableEl.contains(rowEl)
          ? (rowEl.getAttribute('data-editor-node-key') ??
            rowEl.getAttribute('data-node-key'))
          : null;
      setHovered((prev) =>
        prev?.tableNodeKey === tableNodeKey &&
        prev.tableEl === tableEl &&
        prev.wrapperEl === wrapperEl &&
        prev.initialHoveredRowKey === initialHoveredRowKey
          ? prev
          : {
              initialHoveredRowKey,
              initialPointer,
              tableEl,
              tableNodeKey,
              wrapperEl,
            }
      );
    };

    const handlePointerOver = (event: PointerEvent) => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      const tableEl =
        target.closest<HTMLTableElement>('table[data-table-passive="true"]') ??
        target
          .closest<HTMLDivElement>('[data-table-wrapper="true"]')
          ?.querySelector<HTMLTableElement>(
            ':scope > table[data-table-passive="true"]'
          ) ??
        target
          .closest<HTMLDivElement>('[data-table-wrapper="true"]')
          ?.querySelector<HTMLTableElement>(':scope > table') ??
        null;

      if (!tableEl || !root.contains(tableEl)) {
        if (event.buttons === 0 && hoveredRef.current !== null) {
          scheduleHoverClear();
        }
        return;
      }

      activateHoveredTable(tableEl, target, {
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: event.pointerType,
        target,
      });
    };

    const handlePointerMove = (event: PointerEvent) => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      const cur = hoveredRef.current;
      if (
        cur &&
        cur.tableEl.isConnected &&
        cur.wrapperEl.isConnected &&
        (cur.tableEl.contains(target) || cur.wrapperEl.contains(target))
      ) {
        return;
      }
      if (cur && (!cur.tableEl.isConnected || !cur.wrapperEl.isConnected)) {
        hoveredRef.current = null;
        setHovered((prev) =>
          prev && (!prev.tableEl.isConnected || !prev.wrapperEl.isConnected)
            ? null
            : prev
        );
      }
      handlePointerOver(event);
    };

    const handlePointerLeave = (event: PointerEvent) => {
      if (event.buttons === 0) scheduleHoverClear();
    };

    const handleMouseDown = (event: MouseEvent) => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      if (!target.closest('[data-table-wrapper="true"]')) {
        if (!busyRef.current) {
          cancelHoverClear();
          setHovered((prev) => (prev === null ? prev : null));
        }
        return;
      }
      if (event.button !== 0 || event.ctrlKey) return;
      if (!target.closest('table[data-table-passive="true"]')) return;

      const sel = editor.read.selection();
      if (
        sel &&
        'paths' in sel &&
        Array.isArray(sel.paths) &&
        sel.paths.length > 1
      ) {
        const cellEl = target.closest<HTMLTableCellElement>(
          'td[data-editor-node-key], th[data-editor-node-key]'
        );
        const cellKey = cellEl?.getAttribute(
          'data-editor-node-key'
        ) as NodeKey | null;
        const cellPath =
          (cellKey ? editor.read.nodes.get(cellKey)?.[1] : undefined) ??
          sel.paths[0];
        const point = cellPath ? editor.read.points.start(cellPath) : null;
        if (point) {
          editor.tx((tx) => {
            tx.setSelection({ anchor: point, focus: point, kind: 'text' });
          });
        }
      }
    };

    const seedHoveredTable = () => {
      try {
        const seededTable =
          root.querySelector<HTMLTableElement>(
            'table[data-table-passive="true"]:hover'
          ) ??
          root
            .querySelector<HTMLDivElement>('[data-table-wrapper="true"]:hover')
            ?.querySelector<HTMLTableElement>(
              ':scope > table[data-table-passive="true"]'
            ) ??
          null;
        if (seededTable && root.contains(seededTable)) {
          const seededRow = seededTable.querySelector<HTMLTableRowElement>(
            'tr[data-editor-node-key]:hover, tr[data-node-key]:hover'
          );
          const seededTarget = seededRow ?? seededTable;
          const seededRect = seededTarget.getBoundingClientRect();
          activateHoveredTable(seededTable, seededTarget, {
            buttons: 0,
            clientX: seededRect.left + seededRect.width / 2,
            clientY: seededRect.top + seededRect.height / 2,
            pointerType: 'mouse',
            target: seededTarget,
          });
        }
      } catch {
        // Ignore environments without :hover selector support.
      }
    };

    seedHoveredTable();
    const stopRemount = subscribePassiveTableRemount(editor, () => {
      seedHoveredTable();
    });
    const stopDomMount = subscribeAnyPassiveTableDomMount(editor, () => {
      seedHoveredTable();
    });

    root.addEventListener('pointerover', handlePointerOver, { passive: true });
    root.addEventListener('pointermove', handlePointerMove, { passive: true });
    root.addEventListener('pointerleave', handlePointerLeave);
    root.addEventListener('mousedown', handleMouseDown);

    return () => {
      cancelHoverClear();
      stopRemount();
      stopDomMount();
      root.removeEventListener('pointerover', handlePointerOver);
      root.removeEventListener('pointermove', handlePointerMove);
      root.removeEventListener('pointerleave', handlePointerLeave);
      root.removeEventListener('mousedown', handleMouseDown);
    };
  }, [cancelHoverClear, editableRoot, editor, scheduleHoverClear]);

  const resolvedHoveredDom =
    hoveredDom ??
    (hovered && hovered.tableEl.isConnected && hovered.wrapperEl.isConnected
      ? {
          tableEl: hovered.tableEl,
          tableNodeKey: hovered.tableNodeKey,
          wrapperEl: hovered.wrapperEl,
        }
      : null);

  const activeDom =
    hovered && resolvedHoveredDom
      ? {
          initialHoveredRowKey: hovered.initialHoveredRowKey,
          initialPointer: hovered.initialPointer,
          tableEl: resolvedHoveredDom.tableEl,
          tableNodeKey: resolvedHoveredDom.tableNodeKey,
          wrapperEl: resolvedHoveredDom.wrapperEl,
        }
      : selectedLive
        ? {
            initialHoveredRowKey: null,
            initialPointer: null,
            tableEl: selectedLive.tableEl,
            tableNodeKey: selectedLive.tableNodeKey,
            wrapperEl: selectedLive.wrapperEl,
          }
        : null;

  const activeTableKey = activeDom?.tableNodeKey ?? null;
  const tableDocVersion = useTableCommitVersion(editor, [
    'structure',
    'properties',
    'replace',
  ]);
  const nextActiveElement =
    editor && activeTableKey
      ? (findTablePathByKeyOrElement(editor, activeTableKey)?.[0] ?? null)
      : null;
  void tableDocVersion;
  const [stableActiveElement, setStableActiveElement] =
    useState<TableElement | null>(nextActiveElement);
  const sameActive = sameTableSummary(stableActiveElement, nextActiveElement);
  if (!sameActive) {
    setStableActiveElement(nextActiveElement);
  }
  const activeElement = sameActive ? stableActiveElement : nextActiveElement;

  const active: TableOverlayTarget | null =
    activeDom && activeElement
      ? { ...activeDom, element: activeElement }
      : null;

  useEffect(() => {
    busyRef.current = false;
  }, [activeTableKey]);

  const separateSelectedToolbar =
    selectedLive &&
    String(active?.tableNodeKey ?? '') !== String(selectedLive.tableNodeKey)
      ? selectedLive
      : null;

  return {
    active,
    authoredPreview,
    selectedCellCount,
    selectedTableKey,
    separateSelectedToolbar,
    setBusy,
  };
}

const TABLE_TOOLBAR_MENU_SELECTOR =
  '[role="menu"], [role="listbox"], [data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]';

const TABLE_INTERACTIVE_CHROME_SELECTOR =
  '[data-table-row-handle-slot="true"], [data-table-column-handle="true"], [data-table-overlay="true"], [data-table-extend-bar]';

const TABLE_DISMISSAL_MODIFIER_KEYS = new Set([
  'Alt',
  'Control',
  'Meta',
  'Shift',
]);

type ActiveTableToolbar = {
  barRef: React.RefObject<HTMLDivElement | null>;
  handleMenuOpen: boolean;
  ownedOverlayOpen: boolean;
  tableNodeKey: TableNodeKey;
};

type TableToolbarDismissalStore = {
  activeToolbars: Set<ActiveTableToolbar>;
  detach: (() => void) | null;
  dismissedTableKey: TableNodeKey | null;
  listeners: Set<() => void>;
  pendingKeyboardEntry: boolean;
};

const tableToolbarDismissals = new WeakMap<
  Editor,
  TableToolbarDismissalStore
>();

const getTableToolbarDismissalStore = (
  editor: Editor
): TableToolbarDismissalStore => {
  let store = tableToolbarDismissals.get(editor);
  if (!store) {
    store = {
      activeToolbars: new Set(),
      detach: null,
      dismissedTableKey: null,
      listeners: new Set(),
      pendingKeyboardEntry: false,
    };
    tableToolbarDismissals.set(editor, store);
  }
  return store;
};

const resolveTableHostElement = (
  editor: Editor,
  tableNodeKey: TableNodeKey
): HTMLElement | null => {
  const entry = editor.read.nodes.get(tableNodeKey as NodeKey);
  const tableNode =
    entry && isElementNode(entry[0]) && entry[0].type === 'table'
      ? entry[0]
      : null;
  if (!tableNode) return null;
  const editable =
    (editor.api?.dom?.editable?.() as HTMLElement | null | undefined) ?? null;
  return resolveTableDomNode(editor, editable, tableNodeKey, tableNode);
};

const isInsideTableTarget = (
  editor: Editor,
  tableNodeKey: TableNodeKey,
  target: Element
): boolean => {
  const tableHostEl = resolveTableHostElement(editor, tableNodeKey);
  if (!tableHostEl?.contains(target)) return false;
  const tableEl =
    tableHostEl.tagName === 'TABLE'
      ? tableHostEl
      : tableHostEl.querySelector('table');
  return (
    Boolean(tableEl?.contains(target)) ||
    Boolean(target.closest(TABLE_INTERACTIVE_CHROME_SELECTOR))
  );
};

const resolveInsideTableKey = (
  editor: Editor,
  target: Element
): TableNodeKey | null => {
  const editable =
    (editor.api?.dom?.editable?.() as HTMLElement | null | undefined) ?? null;
  if (!editable?.contains(target)) return null;

  const wrapperEl = target.closest('[data-table-wrapper="true"]');
  if (wrapperEl && editable.contains(wrapperEl)) {
    const tableKey = wrapperEl
      .closest('[data-editor-node-key]')
      ?.getAttribute('data-editor-node-key') as NodeKey | null;
    if (tableKey && isInsideTableTarget(editor, tableKey, target)) {
      return tableKey;
    }
  }

  let cur: Element | null = target;
  while (cur && editable.contains(cur)) {
    const key = cur.getAttribute('data-editor-node-key');
    if (key) {
      const entry = editor.read.nodes.get(key);
      if (entry && isElementNode(entry[0]) && entry[0].type === 'table') {
        return isInsideTableTarget(editor, key, target) ? key : null;
      }
    }
    cur = cur.parentElement;
  }

  return null;
};

const getSelectionTableKey = (editor: Editor): TableNodeKey | null => {
  const tableSel = readActiveTableSelection(editor);
  if (tableSel?.tableKey) return tableSel.tableKey;
  const sel = editor.read.selection();
  if (!sel) return null;
  const root =
    'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;
  const candidatePath =
    sel.kind === 'grid'
      ? sel.tablePath
      : sel.kind === 'text'
        ? sel.anchor.path
        : sel.kind === 'node' && sel.paths.length > 0
          ? sel.paths[0]
          : null;
  if (!candidatePath) return null;
  for (let depth = candidatePath.length; depth >= 1; depth -= 1) {
    const prefix = candidatePath.slice(0, depth);
    const node = editor.read.node(prefix, root);
    if (node && isElementNode(node) && node.type === 'table') {
      return editor.read.key(node, root);
    }
  }
  return null;
};

const setDismissedTableToolbar = (
  editor: Editor,
  tableNodeKey: TableNodeKey | null
) => {
  const store = getTableToolbarDismissalStore(editor);
  if (tableNodeKey !== null) {
    store.pendingKeyboardEntry = false;
  }
  if (store.dismissedTableKey === tableNodeKey) {
    syncTableToolbarDismissalListeners(editor, store);
    return;
  }
  store.dismissedTableKey = tableNodeKey;
  syncTableToolbarDismissalListeners(editor, store);
  for (const listener of store.listeners) {
    listener();
  }
};

function syncTableToolbarDismissalListeners(
  editor: Editor,
  store: TableToolbarDismissalStore
) {
  const needed =
    store.listeners.size > 0 ||
    store.activeToolbars.size > 0 ||
    store.dismissedTableKey !== null;

  if (!needed) {
    store.detach?.();
    store.detach = null;
    store.pendingKeyboardEntry = false;
    return;
  }

  if (store.detach) return;

  let activeBarDoc: Document | null = null;
  for (const active of store.activeToolbars) {
    if (active.barRef.current?.ownerDocument) {
      activeBarDoc = active.barRef.current.ownerDocument;
      break;
    }
  }

  const editableEl =
    (editor.api?.dom?.editable?.() as HTMLElement | null | undefined) ?? null;
  const doc =
    activeBarDoc ??
    editableEl?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  if (!doc) return;

  const win = doc.defaultView;
  const listenerTarget = win ?? doc;

  const onPointerDown = (event: Event) => {
    const pointerEvent = event as PointerEvent;
    if (pointerEvent.button !== 0 || pointerEvent.ctrlKey) return;

    const editable =
      (editor.api?.dom?.editable?.() as HTMLElement | null | undefined) ?? null;
    if (editable && !editable.isConnected) {
      setDismissedTableToolbar(editor, null);
      return;
    }

    const NodeCtor = win?.Node ?? Node;
    const ElementCtor = win?.Element ?? Element;
    const targetNode = event.target instanceof NodeCtor ? event.target : null;
    if (!targetNode) return;

    const targetEl =
      targetNode instanceof ElementCtor ? targetNode : targetNode.parentElement;

    for (const active of store.activeToolbars) {
      if (
        active.barRef.current?.contains(targetNode) ||
        ((active.ownedOverlayOpen || active.handleMenuOpen) &&
          Boolean(targetEl?.closest(TABLE_TOOLBAR_MENU_SELECTOR)))
      ) {
        return;
      }
    }

    store.pendingKeyboardEntry = false;

    const pressedTableKey = targetEl
      ? resolveInsideTableKey(editor, targetEl)
      : null;

    if (pressedTableKey) {
      setDismissedTableToolbar(editor, null);
      return;
    }

    const activeTableKey =
      store.dismissedTableKey ??
      getSelectionTableKey(editor) ??
      store.activeToolbars.values().next().value?.tableNodeKey ??
      null;

    if (activeTableKey) {
      setDismissedTableToolbar(editor, activeTableKey);
    }
  };

  const onKeyDown = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (store.dismissedTableKey === null) return;

    const editable =
      (editor.api?.dom?.editable?.() as HTMLElement | null | undefined) ?? null;
    if (editable && !editable.isConnected) {
      setDismissedTableToolbar(editor, null);
      return;
    }

    if (
      keyEvent.isComposing ||
      keyEvent.key === 'Escape' ||
      TABLE_DISMISSAL_MODIFIER_KEYS.has(keyEvent.key)
    ) {
      return;
    }

    if (getSelectionTableKey(editor) !== store.dismissedTableKey) {
      store.pendingKeyboardEntry = true;
    }
  };

  const stopCommit = editor.subscribeCommit((commit) => {
    const key = store.dismissedTableKey;
    if (key === null) return;

    const entry = editor.read.nodes.get(key as NodeKey);
    const liveTable =
      entry && isElementNode(entry[0]) && entry[0].type === 'table'
        ? entry[0]
        : null;

    const rawTags = commit.meta?.tags;
    const isValueReplace =
      commit.meta?.origin === 'value:replace' ||
      rawTags === 'replace' ||
      rawTags === 'value:replace' ||
      (Array.isArray(rawTags) &&
        (rawTags.includes('replace') || rawTags.includes('value:replace')));
    const selectionTableKey = getSelectionTableKey(editor);
    const isDomSelection =
      commit.meta?.origin === 'dom:selection' ||
      commit.meta?.origin === 'dom:padding-click';
    const programmaticTableEntry =
      Boolean(commit.selectionChanged) &&
      !isDomSelection &&
      selectionTableKey !== null &&
      (selectionTableKey !== key || !commit.docChanged);

    if (
      commit.sessionSwapped ||
      isValueReplace ||
      !liveTable ||
      (store.pendingKeyboardEntry && selectionTableKey === key) ||
      programmaticTableEntry
    ) {
      store.pendingKeyboardEntry = false;
      setDismissedTableToolbar(editor, null);
    }
  });

  listenerTarget.addEventListener('pointerdown', onPointerDown, true);
  listenerTarget.addEventListener('keydown', onKeyDown, true);

  store.detach = () => {
    listenerTarget.removeEventListener('pointerdown', onPointerDown, true);
    listenerTarget.removeEventListener('keydown', onKeyDown, true);
    stopCommit();
  };
}

/** Manages temporary dismissal of the floating toolbar for a specific table. */
export function useTableToolbarDismissal(
  tableNodeKey: TableNodeKey
): TableToolbarDismissalState {
  const editor = useOptionalEditor();
  const [fallbackDismissedKey, setFallbackDismissedKey] =
    useState<TableNodeKey | null>(null);

  const subscribeDismissed = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return () => {};
      const store = getTableToolbarDismissalStore(editor);
      store.listeners.add(onStoreChange);
      syncTableToolbarDismissalListeners(editor, store);
      return () => {
        store.listeners.delete(onStoreChange);
        syncTableToolbarDismissalListeners(editor, store);
      };
    },
    [editor]
  );

  const storeDismissed = useSyncExternalStore(
    subscribeDismissed,
    () =>
      editor
        ? getTableToolbarDismissalStore(editor).dismissedTableKey ===
          tableNodeKey
        : false,
    () => false
  );

  const dismissed = editor
    ? storeDismissed
    : fallbackDismissedKey === tableNodeKey;

  const dismiss = useCallback(() => {
    if (editor) {
      setDismissedTableToolbar(editor, tableNodeKey);
    } else {
      setFallbackDismissedKey(tableNodeKey);
    }
  }, [editor, tableNodeKey]);

  const isInsideTarget = useCallback(
    (target: Element) => {
      if (editor) {
        return isInsideTableTarget(editor, tableNodeKey, target);
      }
      const tableMatch = target.closest(
        `[data-table-key="${String(tableNodeKey)}"], table`
      );
      return tableMatch !== null;
    },
    [editor, tableNodeKey]
  );

  return {
    dismiss,
    dismissed,
    isInsideTarget,
  };
}

/** Computes visibility state for a table's floating selection toolbar. */
export function useTableFloatingToolbar(
  options: TableFloatingToolbarOptions
): TableFloatingToolbarResult {
  const editor = useOptionalEditor();
  const {
    barRef,
    handleMenuOpen = false,
    hasToolbarAccess = true,
    ownedOverlayOpen = false,
    selected,
    selectedCellCount,
    tableNodeKey,
  } = options;

  useEffect(() => {
    if (!editor || !barRef) return undefined;
    const store = getTableToolbarDismissalStore(editor);
    const entry: ActiveTableToolbar = {
      barRef,
      handleMenuOpen,
      ownedOverlayOpen,
      tableNodeKey,
    };
    store.activeToolbars.add(entry);
    syncTableToolbarDismissalListeners(editor, store);
    return () => {
      store.activeToolbars.delete(entry);
      syncTableToolbarDismissalListeners(editor, store);
    };
  }, [barRef, editor, handleMenuOpen, ownedOverlayOpen, tableNodeKey]);

  const isOpen = Boolean(
    hasToolbarAccess &&
    (selected ||
      (selectedCellCount ?? 0) > 0 ||
      handleMenuOpen ||
      ownedOverlayOpen)
  );
  const singleCell = (selectedCellCount ?? 1) <= 1;
  const pending = useMemo(
    () => (isOpen && !singleCell ? { tableNodeKey } : null),
    [isOpen, singleCell, tableNodeKey]
  );
  const [ready, setReady] = useState<typeof pending>(null);
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => setReady(pending), 150);
    return () => clearTimeout(timer);
  }, [pending]);
  return {
    isOpen,
    singleCell,
    showContent: isOpen && (singleCell || ready === pending),
  };
}

/** Manages row and column counts and executes cell split commands. */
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
        const pluginUpdate = editor.plugin(TablePlugin).update as {
          readonly split?: (
            options?: Readonly<Record<string, unknown>>
          ) => boolean;
        };
        if (typeof pluginUpdate?.split === 'function') {
          pluginUpdate.split({
            columns: nextColumns,
            rows: nextRows,
          });
        } else {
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
        editor.api?.dom?.focus?.();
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

const TABLE_SURFACE_RESIZE_EDGE = 8;
const TABLE_SURFACE_CLOSE_GRACE_MS = 175;
const TABLE_SURFACE_RESIZE_STEP = 16;
const TABLE_SURFACE_MIN_COL_WIDTH = 48;
const TABLE_SURFACE_MIN_ROW_HEIGHT = 24;
const TABLE_SURFACE_DEFERRED_ROW_COUNT = 100;
const TABLE_SURFACE_DEFERRED_CELL_COUNT = 400;
const TABLE_SURFACE_EXTEND_THRESHOLD = 8;
const TABLE_SURFACE_EXTEND_ROW_STEP = 36;
const TABLE_SURFACE_EXTEND_COL_STEP = 80;
const TABLE_SURFACE_CELL_SELECTOR =
  'td[data-editor-node-key], th[data-editor-node-key]';

const TABLE_SORT_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});
const TABLE_SORTABLE_NUMBER_RE =
  /^([$€£¥]?)\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|ms|s|kb|mb|gb|tb|px|x)?$/i;

function parseTableSortableNumber(
  text: string
): Readonly<{ unit: string; value: number }> | null {
  const match = TABLE_SORTABLE_NUMBER_RE.exec(text);
  if (!match) return null;
  const [, prefix = '', rawNumber = '', suffix = ''] = match;
  const value = Number(rawNumber.replaceAll(',', ''));
  if (!Number.isFinite(value)) return null;
  return { unit: `${prefix}|${suffix.toLowerCase()}`, value };
}

function isRtlDomElement(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  return (
    el.ownerDocument?.defaultView?.getComputedStyle?.(el)?.direction === 'rtl'
  );
}

function getContentTableRowsDom(
  table: HTMLTableElement
): HTMLTableRowElement[] {
  const rows: HTMLTableRowElement[] = [];
  const collect = (section: HTMLTableSectionElement | null) => {
    if (!section) return;
    for (const child of section.children) {
      if (
        child instanceof HTMLTableRowElement &&
        child.getAttribute('data-editor-page-gap-row') !== 'true' &&
        child.getAttribute('data-editor-page-header-mirror') !== 'true'
      ) {
        rows.push(child);
      }
    }
  };
  collect(table.tHead);
  for (const tbody of table.tBodies) collect(tbody);
  collect(table.tFoot);
  return rows;
}

function sumColumnWidths(widths: readonly number[], end: number): number {
  let total = 0;
  for (let i = 0; i < end && i < widths.length; i += 1) {
    total += widths[i] ?? 0;
  }
  return total;
}

function placeTableControlBox(
  el: HTMLElement | null,
  box: Partial<Record<'height' | 'left' | 'top' | 'width', number>> | null
): void {
  if (!el) return;
  if (!box) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  for (const [side, value] of Object.entries(box)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      el.style.setProperty(side, `${value}px`);
    }
  }
}

function paintTableIndicatorLine(
  el: HTMLElement | null,
  offset: number | null
): void {
  if (!el) return;
  if (offset === null || !Number.isFinite(offset)) {
    el.style.display = 'none';
    el.style.removeProperty('left');
    return;
  }
  el.style.display = 'block';
  el.style.left = `${offset}px`;
}

function getElementTransformScale(el: HTMLElement | null): {
  readonly x: number;
  readonly y: number;
} {
  if (!el) return { x: 1, y: 1 };
  const rect = el.getBoundingClientRect();
  const rawX =
    el.offsetWidth > 0 && Math.abs(rect.width - el.offsetWidth) > 0.5
      ? rect.width / el.offsetWidth
      : 1;
  const rawY =
    el.offsetHeight > 0 && Math.abs(rect.height - el.offsetHeight) > 0.5
      ? rect.height / el.offsetHeight
      : 1;
  return {
    x: Number.isFinite(rawX) && rawX > 0.05 ? rawX : 1,
    y: Number.isFinite(rawY) && rawY > 0.05 ? rawY : 1,
  };
}

function paintLogicalTableIndicator(
  el: HTMLElement | null,
  table: HTMLTableElement | null,
  wrapper: HTMLDivElement | null,
  logicalOffset: number | null
): void {
  if (logicalOffset === null || !table || !wrapper) {
    paintTableIndicatorLine(el, logicalOffset);
    return;
  }
  const rtl = isRtlDomElement(table);
  const tableRect = table.getBoundingClientRect();
  const wrapperRect = wrapper.getBoundingClientRect();
  const scaleX = getElementTransformScale(wrapper).x;
  const hasLayout = tableRect.width > 0 || wrapperRect.width > 0;
  const x = hasLayout
    ? rtl
      ? (tableRect.right - wrapperRect.left) / scaleX - logicalOffset
      : (tableRect.left - wrapperRect.left) / scaleX + logicalOffset
    : rtl
      ? wrapper.clientWidth - logicalOffset
      : logicalOffset;
  paintTableIndicatorLine(el, x);
}

function sameTablePageSlicesList(
  left: readonly TablePageSlice[],
  right: readonly TablePageSlice[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (slice, index) =>
        slice.id === right[index].id &&
        Math.abs(slice.top - right[index].top) <= 0.5 &&
        Math.abs(slice.height - right[index].height) <= 0.5
    )
  );
}

function measureTablePageSlicesDom(
  table: HTMLTableElement,
  wrapper: HTMLDivElement
): TablePageSlice[] | null {
  if (table.closest('[data-editor-pagination-measuring="true"]')) return null;
  const sections: HTMLTableSectionElement[] = [];
  if (table.tHead) sections.push(table.tHead);
  for (const tbody of table.tBodies) sections.push(tbody);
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
  const zoom = getElementTransformScale(wrapper).y;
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
        if (node.getBoundingClientRect().height > 0.5) flush();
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
        if (currentId === null && nodeKey) currentId = nodeKey;
        currentTop = Math.min(currentTop, top);
        currentBottom = Math.max(currentBottom, bottom);
      }
    }
  }
  flush();
  return slices.length > 1 ? slices : [];
}

function getRowEntriesFromMap(
  element: TableElement,
  tablePath: Path,
  rowIndex: number
): Array<{
  readonly col: number;
  readonly colSpan: number;
  readonly path: Path;
  readonly physCol: number;
  readonly physRow: number;
  readonly row: number;
  readonly rowSpan: number;
}> {
  const map = TableMap.get(element);
  if (rowIndex < 0 || rowIndex >= map.height) return [];

  const physByOrd = new Map<number, readonly [number, number]>();
  let ord = 0;
  for (let r = 0; r < element.children.length; r += 1) {
    const row = element.children[r];
    if (!isElementNode(row)) continue;
    for (let c = 0; c < row.children.length; c += 1) {
      const cell = row.children[c];
      if (!isElementNode(cell)) continue;
      physByOrd.set(ord, [r, c]);
      ord += 1;
    }
  }

  let startRow = rowIndex;
  let endRow = rowIndex;
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (let r = startRow; r <= endRow; r += 1) {
      for (let c = 0; c < map.width; c += 1) {
        const cellOrd = map.grid[r * map.width + c];
        if (cellOrd === undefined || cellOrd < 0) continue;
        const cellStart = map.cellRows[cellOrd] ?? r;
        const cellEnd = cellStart + (map.cellRowSpans[cellOrd] ?? 1) - 1;
        if (cellStart < startRow) {
          startRow = cellStart;
          expanded = true;
        }
        if (cellEnd > endRow) {
          endRow = cellEnd;
          expanded = true;
        }
      }
    }
  }

  const seen = new Set<number>();
  const out: Array<{
    readonly col: number;
    readonly colSpan: number;
    readonly path: Path;
    readonly physCol: number;
    readonly physRow: number;
    readonly row: number;
    readonly rowSpan: number;
  }> = [];

  for (let r = startRow; r <= endRow; r += 1) {
    for (let c = 0; c < map.width; c += 1) {
      const cellOrd = map.grid[r * map.width + c];
      if (cellOrd === undefined || cellOrd < 0 || seen.has(cellOrd)) continue;
      seen.add(cellOrd);
      const phys = physByOrd.get(cellOrd);
      if (!phys) continue;
      out.push({
        col: map.cellCols[cellOrd] ?? c,
        colSpan: map.cellColSpans[cellOrd] ?? 1,
        path: [...tablePath, phys[0], phys[1]],
        physCol: phys[1],
        physRow: phys[0],
        row: map.cellRows[cellOrd] ?? r,
        rowSpan: map.cellRowSpans[cellOrd] ?? 1,
      });
    }
  }
  return out;
}

function getColumnEntriesFromMap(
  element: TableElement,
  tablePath: Path,
  colIndex: number
): Array<{
  readonly col: number;
  readonly colSpan: number;
  readonly path: Path;
  readonly physCol: number;
  readonly physRow: number;
  readonly row: number;
  readonly rowSpan: number;
}> {
  const map = TableMap.get(element);
  if (colIndex < 0 || colIndex >= map.width) return [];

  const physByOrd = new Map<number, readonly [number, number]>();
  let ord = 0;
  for (let r = 0; r < element.children.length; r += 1) {
    const row = element.children[r];
    if (!isElementNode(row)) continue;
    for (let c = 0; c < row.children.length; c += 1) {
      const cell = row.children[c];
      if (!isElementNode(cell)) continue;
      physByOrd.set(ord, [r, c]);
      ord += 1;
    }
  }

  const seen = new Set<number>();
  const out: Array<{
    readonly col: number;
    readonly colSpan: number;
    readonly path: Path;
    readonly physCol: number;
    readonly physRow: number;
    readonly row: number;
    readonly rowSpan: number;
  }> = [];

  for (let r = 0; r < map.height; r += 1) {
    const cellOrd = map.grid[r * map.width + colIndex];
    if (cellOrd === undefined || cellOrd < 0 || seen.has(cellOrd)) continue;
    seen.add(cellOrd);
    const phys = physByOrd.get(cellOrd);
    if (!phys) continue;
    out.push({
      col: map.cellCols[cellOrd] ?? colIndex,
      colSpan: map.cellColSpans[cellOrd] ?? 1,
      path: [...tablePath, phys[0], phys[1]],
      physCol: phys[1],
      physRow: phys[0],
      row: map.cellRows[cellOrd] ?? r,
      rowSpan: map.cellRowSpans[cellOrd] ?? 1,
    });
  }
  return out;
}

function isTableColumnSpanFree(
  element: TableElement,
  colIndex: number
): boolean {
  const entries = getColumnEntriesFromMap(element, [], colIndex);
  return entries.length > 0 && entries.every((e) => e.colSpan === 1);
}

function canMoveTableColumn(
  element: TableElement,
  from: number,
  to: number
): boolean {
  const map = TableMap.get(element);
  if (
    from < 0 ||
    to < 0 ||
    from >= map.width ||
    to >= map.width ||
    from === to
  ) {
    return false;
  }
  if (!isTableColumnSpanFree(element, from)) return false;
  if (!isTableColumnSpanFree(element, to)) return false;
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  for (let c = lo; c <= hi; c += 1) {
    if (!isTableColumnSpanFree(element, c)) return false;
  }
  return true;
}

type ResizeHandle =
  | { colIndex: number; rowIndex?: never }
  | { rowIndex: number; colIndex?: never };
type TableResizeOptions = {
  containerRef?: React.RefObject<HTMLElement | null>;
  element: TableElement;
  tableRef: React.RefObject<HTMLTableElement | null>;
  onResize: (resize: TableResize) => void;
  onResizeEnd: () => void;
};
type TableControlsOptions = TableResizeOptions & {
  wrapperRef: React.RefObject<HTMLDivElement | null>;
  controlColumnWidth?: number;
  deferColumnResize?: boolean;
  isAxisLocked?: (axis: 'row' | 'column', index: number) => boolean;
  onColumnHandleClick?: (event: TableControlsColumnClickEvent) => void;
};

/** Previews a pointer resize and commits the last position in one undo step. */
export function useTableResize(options: TableResizeOptions) {
  return useResizeGesture(options);
}

function useResizeGesture({
  containerRef,
  element,
  tableRef,
  onResize,
  onResizeEnd,
}: Omit<TableResizeOptions, 'element'> & { element: TableElement | null }) {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const key = element && editor?.read.key(element);
  const intent = useEditorSelector(
    (ed) => {
      const state = readAuthoredViewState(ed);
      return state.previewMode ?? (state.suggesting ? 'suggesting' : 'editing');
    },
    { dependsOn: ['authored'] }
  );
  const cancel = useRef<(() => void) | null>(null);
  useIsomorphicLayoutEffect(
    () => () => cancel.current?.(),
    [editor, key, readOnly, intent, tableRef]
  );
  return useCallback(
    (event: React.PointerEvent<HTMLElement>, handle: ResizeHandle) => {
      const table = tableRef.current;
      const container = containerRef?.current ?? table;
      const win = table?.ownerDocument.defaultView;
      if (
        !editor ||
        !key ||
        readOnly ||
        editor.read.view.isReadOnly() ||
        event.defaultPrevented ||
        !event.isPrimary ||
        event.button !== 0 ||
        !table?.isConnected ||
        !win ||
        !container?.contains(event.currentTarget)
      ) {
        return false;
      }
      const entry = findTablePathByKeyOrElement(editor, key);
      if (
        !entry ||
        isTableGridLocked(entry[0]) ||
        readAuthoredViewState(editor).authoredPreview
      ) {
        return false;
      }
      const [current, path] = entry;
      const plugin = editor.plugin(BaseTablePlugin);
      const isRow = handle.rowIndex !== undefined;
      const scale = getElementTransformScale(table);
      const rawHeight = isRow
        ? getContentTableRowsDom(table)[
            handle.rowIndex
          ]?.getBoundingClientRect().height
        : 0;
      const height = rawHeight ? rawHeight / scale.y : 0;
      if (isRow && !height) return false;
      const widths = !isRow
        ? measureTableWidths(table, TableMap.get(current).width)
        : null;
      const resize = plugin.api.createResize(
        current,
        isRow
          ? { height, rowIndex: handle.rowIndex }
          : { colIndex: handle.colIndex, widths: widths ?? undefined }
      );
      const rtl = !isRow && isRtlDomElement(table);
      const start = isRow ? event.clientY : event.clientX;
      const value = (ev: PointerEvent): TableResize => {
        const delta =
          (((isRow ? ev.clientY : ev.clientX) - start) /
            (isRow ? scale.y : scale.x)) *
          (rtl ? -1 : 1);
        const next = resize(delta);
        if (next.columns && widths && !current.columnWidths) {
          const used = new Set(next.columns.map((c) => c.colIndex));
          return {
            columns: [
              next.columns[0],
              ...next.columns.slice(1),
              ...widths.flatMap((width, colIndex) =>
                used.has(colIndex) ? [] : [{ colIndex, width }]
              ),
            ],
          };
        }
        return next;
      };
      const valid = () =>
        tableRef.current === table &&
        table.isConnected &&
        !editor.read.view.isReadOnly() &&
        editor.read.node(path) === current &&
        !readAuthoredViewState(editor).authoredPreview;
      const { pointerId } = event;
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (valid()) onResize(value(ev));
        else finish();
      };
      const end = (ev: PointerEvent) => {
        if (ev.pointerId === pointerId) {
          finish(ev.type === 'pointerup' ? ev : undefined);
        }
      };
      const blur = () => finish();
      const escape = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape') return;
        // native-override: cancel the active drag before Escape closes the surrounding UI.
        ev.preventDefault();
        ev.stopPropagation();
        finish();
      };
      const finish = (ev?: PointerEvent) => {
        win.removeEventListener('pointermove', move);
        win.removeEventListener('pointerup', end);
        win.removeEventListener('pointercancel', end);
        win.removeEventListener('blur', blur);
        win.removeEventListener('keydown', escape, true);
        cancel.current = null;
        try {
          if (ev && valid() && (isRow ? ev.clientY : ev.clientX) !== start) {
            plugin.update.resize({ at: path, ...value(ev) });
          }
        } finally {
          onResizeEnd();
        }
      };
      cancel.current?.();
      cancel.current = blur;
      win.addEventListener('pointermove', move);
      win.addEventListener('pointerup', end);
      win.addEventListener('pointercancel', end);
      win.addEventListener('blur', blur);
      win.addEventListener('keydown', escape, true);
      // native-override: dragging a resize handle must not move the text selection.
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    [containerRef, editor, key, onResize, onResizeEnd, readOnly, tableRef]
  );
}

function measureTableWidths(table: HTMLTableElement, count: number) {
  const cols = Array.from(
    table.querySelectorAll('colgroup > col:not([data-table-control-col])')
  );
  if (cols.length === count) {
    const scaleX = getElementTransformScale(table).x;
    const widths = cols.map(
      (col) => col.getBoundingClientRect().width / scaleX
    );
    if (widths.every((width) => width > 0)) return widths;
  }
  return measureDomColumnWidths(table, count);
}

/** Binds table handles to a custom table and wrapper rendered by the caller. */
export function useTableControls(
  options: TableControlsOptions
): TableControlsResult {
  const editor = useOptionalEditor();
  const [hosts, setHosts] = useState<{
    tableEl: HTMLTableElement;
    wrapperEl: HTMLDivElement;
  }>();
  useIsomorphicLayoutEffect(() => {
    const tableEl = options.tableRef.current;
    const wrapperEl = options.wrapperRef.current;
    if (
      tableEl &&
      wrapperEl &&
      (hosts?.tableEl !== tableEl || hosts.wrapperEl !== wrapperEl)
    ) {
      setHosts({ tableEl, wrapperEl });
    }
  });
  return useSurface(
    {
      ...hosts,
      element: options.element,
      tableNodeKey: editor?.read.key(options.element) ?? undefined,
      controlColumnWidth: options.controlColumnWidth,
    },
    options
  ).controls;
}

/** Provides interactive row/column handles, resize grips, and menus for a table. */
export function useTableSurface(
  options?: TableSurfaceOptions
): TableSurfaceResult {
  return useSurface(options);
}

function useSurface(
  options?: Partial<TableSurfaceOptions>,
  custom?: TableControlsOptions
): TableSurfaceResult {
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
      const tablePlugin = innerEditor.plugin(BaseTablePlugin);
      const nextLockState =
        liveTable && tablePlugin.installed
          ? tablePlugin.api.lockState({ at: liveTable })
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

  const tableRef = useRef<HTMLTableElement | null>(tableEl);
  const wrapperRef = useRef<HTMLDivElement | null>(wrapperEl);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const columnResizeRef = useRef<HTMLDivElement | null>(null);
  const rowResizeRef = useRef<HTMLDivElement | null>(null);
  const columnHandleRef = useRef<HTMLDivElement | null>(null);
  const columnInsertRef = useRef<HTMLButtonElement | null>(null);
  const rowInsertRef = useRef<HTMLButtonElement | null>(null);
  const dragIndicatorRef = useRef<HTMLDivElement | null>(null);
  const hoverIndicatorRef = useRef<HTMLDivElement | null>(null);
  const rowHandleSlotRef = useRef<HTMLDivElement | null>(null);

  const activeEdgeRef = useRef<{
    cell: HTMLTableCellElement;
    colAtStart: boolean;
    gripCol: number | null;
    gripRow: number | null;
    rowAtStart: boolean;
  } | null>(null);
  const placedRef = useRef<TableControlsPlaced | null>(null);
  const insertGapRef = useRef<{
    column: { before: boolean; colIndex: number } | null;
    row: { before: boolean; rowIndex: number } | null;
  }>({ column: null, row: null });
  const focusWithinRef = useRef(false);
  const heldRef = useRef(false);
  const clearHeldRef = useRef<(() => void) | null>(null);
  const menuOpenRef = useRef(false);
  const pointerInsideRef = useRef(false);
  const resizingRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resizedRowsRef = useRef<Set<HTMLTableRowElement>>(new Set());
  const columnDragRef = useRef<{
    admitted: boolean;
    dragging: boolean;
    from: number;
    pointerId: number;
    startX: number;
    to: number;
  } | null>(null);
  const suppressColumnClickRef = useRef(false);
  const extendDragRef = useRef<{
    axis: 'column' | 'row';
    delta: number;
    dragging: boolean;
    pointerId: number;
    rtl: boolean;
    startPos: number;
  } | null>(null);
  const suppressExtendClickRef = useRef(false);

  useIsomorphicLayoutEffect(() => {
    tableRef.current = tableEl;
    wrapperRef.current = wrapperEl;
  }, [tableEl, wrapperEl]);

  const getTableLocation = useCallback((): ResolvedTableLocation | null => {
    if (!editor) return null;
    return resolveTableLocation(editor, tableNodeKey, element);
  }, [editor, element, tableNodeKey]);

  const setMenuOpen = useCallback((open: boolean) => {
    menuOpenRef.current = open;
    setMenuOpenState(open);
  }, []);

  const handleMenuOpen = menuOpen || columnMenuOpen || rowMenuOpen;
  const busy = handleMenuOpen || isResizing;

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  useEffect(
    () => () => {
      onBusyChange?.(false);
      clearHeldRef.current?.();
      clearHeldRef.current = null;
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    },
    [onBusyChange]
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
    const mo =
      typeof MutationObserver === 'function'
        ? new MutationObserver(measure)
        : null;
    mo?.observe(tableEl, { childList: true });
    mo?.observe(tbody, { childList: true });
    const stopResize = observeTableElementResize([tableEl, wrapperEl], measure);
    measure();
    return () => {
      if (frameId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frameId);
      }
      mo?.disconnect();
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
    const sel = editor.read.selection();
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

  const getRenderedWidths = useCallback((): number[] => {
    const t = tableRef.current;
    const measured = t ? measureTableWidths(t, columnCount) : null;
    return measured ?? baseColSizes;
  }, [baseColSizes, columnCount]);

  const columnAtClientX = useCallback(
    (clientX: number): number | null => {
      const t = tableRef.current;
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
    [controlColumnWidth, getRenderedWidths]
  );

  const readCellCoords = useCallback(
    (
      cellEl: HTMLTableCellElement
    ): Readonly<{
      col: number;
      colSpan: number;
      row: number;
      rowSpan: number;
    }> | null => {
      const t = tableRef.current;
      if (!t) return null;
      const key = cellEl.getAttribute('data-editor-node-key');
      const loc = getTableLocation();
      if (key && editor && loc) {
        const entry = editor.read.nodes.get(key);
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
      const contentRows = getContentTableRowsDom(t);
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
    },
    [editor, getTableLocation]
  );

  const syncSelectedColHandle = useCallback(
    (colIndex: number): boolean => {
      const t = tableRef.current;
      const w = wrapperRef.current;
      const handle = columnHandleRef.current;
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
    [controlColumnWidth, getRenderedWidths]
  );

  const hideControls = useCallback(() => {
    placedRef.current = null;
    insertGapRef.current = { column: null, row: null };
    placeTableControlBox(columnResizeRef.current, null);
    placeTableControlBox(rowResizeRef.current, null);
    placeTableControlBox(columnInsertRef.current, null);
    placeTableControlBox(rowInsertRef.current, null);
    if (menuOpenRef.current) {
      if (columnHandleRef.current) {
        columnHandleRef.current.dataset.tableColumnSelected = 'true';
      }
    } else if (
      selectedColumnIndex !== null &&
      !resizingRef.current &&
      !heldRef.current &&
      syncSelectedColHandle(selectedColumnIndex)
    ) {
      // Keep selected column handle visible.
    } else {
      if (columnHandleRef.current) {
        delete columnHandleRef.current.dataset.tableColumnSelected;
      }
      placeTableControlBox(columnHandleRef.current, null);
    }
    paintTableIndicatorLine(hoverIndicatorRef.current, null);
  }, [selectedColumnIndex, syncSelectedColHandle]);

  const showControlsForEdge = useCallback(
    (target: {
      cell: HTMLTableCellElement;
      colAtStart: boolean;
      gripCol: number | null;
      gripRow: number | null;
      rowAtStart: boolean;
    }): TableControlsPlaced | null => {
      const t = tableRef.current;
      const w = wrapperRef.current;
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
      const previousRow =
        target.rowAtStart && info.row > 0 && !atPageBreakStart;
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
      placedRef.current = placed;

      const topPad = atPageBreakStart ? 0 : TABLE_SURFACE_RESIZE_EDGE / 2;
      const bottomPad = beforePageBreak ? 0 : TABLE_SURFACE_RESIZE_EDGE / 2;
      placeTableControlBox(columnResizeRef.current, {
        height: cellHeight + topPad + bottomPad,
        left: placed.columnX,
        top: cellTop - topPad,
      });
      placeTableControlBox(rowResizeRef.current, {
        left: cellLeft,
        top:
          (previousRow ? cellTop : cellBottom) -
          (!previousRow && beforePageBreak ? TABLE_SURFACE_RESIZE_EDGE / 2 : 0),
        width: cellWidth,
      });

      if (menuOpenRef.current) {
        if (columnHandleRef.current) {
          columnHandleRef.current.dataset.tableColumnSelected = 'true';
        }
      } else {
        placeTableControlBox(
          columnHandleRef.current,
          resizingRef.current
            ? null
            : {
                left: rtl ? tableRight - gripMiddle : tableLeft + gripMiddle,
              }
        );
        if (columnHandleRef.current) {
          if (!resizingRef.current && selectedColumnIndex === gripCol) {
            columnHandleRef.current.dataset.tableColumnSelected = 'true';
          } else {
            delete columnHandleRef.current.dataset.tableColumnSelected;
          }
        }
      }

      const showInsert =
        !readOnly &&
        !authoredPreview &&
        !tableGridLocked &&
        !resizingRef.current &&
        !columnDragRef.current &&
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
          insertGapRef.current.column = {
            before: colGap.before,
            colIndex: colGap.colIndex,
          };
          placeTableControlBox(columnInsertRef.current, {
            left: colGap.x,
            top: tableTop,
          });
        } else {
          insertGapRef.current.column = null;
          placeTableControlBox(columnInsertRef.current, null);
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
          insertGapRef.current.row = {
            before: rowGap.before,
            rowIndex: rowGap.rowIndex,
          };
          const rowInsertY =
            !rowGap.before && beforePageBreak
              ? rowGap.y - Math.min(TABLE_SURFACE_RESIZE_EDGE, cellHeight / 2)
              : rowGap.y;
          placeTableControlBox(rowInsertRef.current, {
            left: rtl
              ? tableRight - controlColumnWidth
              : tableLeft + controlColumnWidth,
            top: rowInsertY,
          });
        } else {
          insertGapRef.current.row = null;
          placeTableControlBox(rowInsertRef.current, null);
        }
      } else {
        insertGapRef.current = { column: null, row: null };
        placeTableControlBox(columnInsertRef.current, null);
        placeTableControlBox(rowInsertRef.current, null);
      }

      return placed;
    },
    [
      authoredPreview,
      columnCount,
      controlColumnWidth,
      getRenderedWidths,
      hasMultiCellSelection,
      hideControls,
      readCellCoords,
      readOnly,
      rowCount,
      selectedColumnIndex,
      tableGridLocked,
    ]
  );

  const refreshControls = useCallback(() => {
    if (columnDragRef.current) return;
    if (!columnsResizable) {
      paintTableIndicatorLine(hoverIndicatorRef.current, null);
    }
    if (heldRef.current && !resizingRef.current) {
      hideControls();
      return;
    }
    if (activeEdgeRef.current) {
      showControlsForEdge(activeEdgeRef.current);
    } else {
      hideControls();
    }
  }, [columnsResizable, hideControls, showControlsForEdge]);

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
      for (const row of resizedRowsRef.current) {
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
    resizedRowsRef.current.clear();
  }, [editor, getTableLocation, tableEl, wrapperEl]);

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
      editor.tx((tx) => {
        tx.setNodeProps(loc.tablePath, {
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
      editor.tx((tx) => {
        tx.setNodeProps([...loc.tablePath, rowIndex], { height: rounded });
      });
      return true;
    },
    [editor, getTableLocation, readOnly]
  );

  const resizeWidths = useRef<number[]>([]);
  const startGesture = useResizeGesture({
    containerRef: wrapperRef,
    tableRef,
    element,
    onResize: (resize) => {
      custom?.onResize(resize);
      if (!tableEl || !wrapperEl || !element) return;
      if (resize.rowIndex !== undefined) {
        const row = getContentTableRowsDom(tableEl)[resize.rowIndex];
        if (row) {
          resizedRowsRef.current.add(row);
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
          ? dragIndicatorRef.current
          : hoverIndicatorRef.current,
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
      resizingRef.current = false;
      setIsResizing(false);
      paintTableIndicatorLine(dragIndicatorRef.current, null);
      paintTableIndicatorLine(hoverIndicatorRef.current, null);
      restoreCommittedResizeDom();
      setRefreshTick((v) => v + 1);
      custom?.onResizeEnd();
    },
  });
  const startResizeSession = useCallback(
    (event: React.PointerEvent<HTMLElement>, handle: ResizeHandle) => {
      if (!startGesture(event, handle)) return;
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
      resizingRef.current = true;
      heldRef.current = false;
      setIsResizing(true);
      insertGapRef.current = { column: null, row: null };
      placeTableControlBox(columnHandleRef.current, null);
      placeTableControlBox(columnInsertRef.current, null);
      placeTableControlBox(rowInsertRef.current, null);
      paintTableIndicatorLine(hoverIndicatorRef.current, null);
      if (handle.colIndex !== undefined) {
        resizeWidths.current = getRenderedWidths();
        paintLogicalTableIndicator(
          deferColumnResize
            ? dragIndicatorRef.current
            : hoverIndicatorRef.current,
          tableRef.current,
          wrapperRef.current,
          controlColumnWidth +
            sumColumnWidths(resizeWidths.current, handle.colIndex + 1)
        );
      }
    },
    [controlColumnWidth, deferColumnResize, getRenderedWidths, startGesture]
  );

  const autoFitColumn = useCallback(
    (colIndex: number): boolean => {
      const t = tableRef.current;
      const w = wrapperRef.current;
      if (!t || !w || !editor || !columnsResizable || readOnly) return false;
      const loc = getTableLocation();
      if (!loc) return false;
      const doc = t.ownerDocument;
      const win = doc.defaultView;
      if (!win) return false;

      const entries = getColumnEntriesFromMap(
        loc.element,
        loc.tablePath,
        colIndex
      ).filter((e) => e.col === colIndex && e.colSpan === 1);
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
    ]
  );

  // Passive wrapper pointer & hover tracking
  const trackPointer = useCallback(
    (event: {
      buttons?: number;
      clientX: number;
      clientY: number;
      target: EventTarget | null;
    }) => {
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      const w = wrapperRef.current;
      const t = tableRef.current;
      if (w && !w.hasAttribute('data-table-hovered')) {
        w.setAttribute('data-table-hovered', 'true');
      }
      if (
        resizingRef.current ||
        columnDragRef.current ||
        focusWithinRef.current ||
        menuOpenRef.current
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest('[data-table-wrapper="true"]') !== w) {
        pointerInsideRef.current = false;
        paintTableIndicatorLine(hoverIndicatorRef.current, null);
        activeEdgeRef.current = null;
        refreshControls();
        return;
      }
      pointerInsideRef.current = true;
      if ((event.buttons ?? 0) !== 0) {
        heldRef.current = true;
        activeEdgeRef.current = null;
        hideControls();
        if (!clearHeldRef.current) {
          const ownerWin = w?.ownerDocument.defaultView;
          if (ownerWin) {
            const release = () => {
              clearHeldRef.current?.();
              clearHeldRef.current = null;
              heldRef.current = false;
              refreshControls();
            };
            ownerWin.addEventListener('pointerup', release, { once: true });
            ownerWin.addEventListener('pointercancel', release, { once: true });
            clearHeldRef.current = () => {
              ownerWin.removeEventListener('pointerup', release);
              ownerWin.removeEventListener('pointercancel', release);
            };
          }
        }
        return;
      }
      heldRef.current = false;

      if (
        overlayRef.current?.contains(target) ||
        target.closest('[data-table-extend-bar]')
      ) {
        paintTableIndicatorLine(
          hoverIndicatorRef.current,
          columnsResizable &&
            target === columnResizeRef.current &&
            placedRef.current
            ? placedRef.current.columnX
            : null
        );
        return;
      }

      if (target.closest('[data-editor-root-chrome-ignore="true"]')) {
        return;
      }
      const cell = target.closest<HTMLTableCellElement>(
        TABLE_SURFACE_CELL_SELECTOR
      );
      if (!cell || cell.closest('table') !== t) {
        paintTableIndicatorLine(hoverIndicatorRef.current, null);
        activeEdgeRef.current = null;
        refreshControls();
        return;
      }

      const rect = cell.getBoundingClientRect();
      const startX = isRtlDomElement(t) ? rect.right : rect.left;
      const coords = readCellCoords(cell);
      const edge = {
        cell,
        colAtStart:
          Math.abs(event.clientX - startX) <= TABLE_SURFACE_RESIZE_EDGE,
        gripCol: columnAtClientX(event.clientX),
        gripRow: coords?.row ?? null,
        rowAtStart:
          Math.abs(event.clientY - rect.top) <= TABLE_SURFACE_RESIZE_EDGE,
      };
      activeEdgeRef.current = edge;
      const placed = showControlsForEdge(edge);
      if (placed) {
        setActiveColIndex(placed.gripCol);
        setActiveRowIndex(placed.gripRow);
      }
      const origin = w?.getBoundingClientRect();
      const scaleX = getElementTransformScale(w).x;
      const onColumnEdge =
        columnsResizable &&
        placed &&
        origin &&
        Math.abs((event.clientX - origin.left) / scaleX - placed.columnX) <=
          TABLE_SURFACE_RESIZE_EDGE / 2;
      paintTableIndicatorLine(
        hoverIndicatorRef.current,
        onColumnEdge && placed ? placed.columnX : null
      );
    },
    [
      columnAtClientX,
      columnsResizable,
      hideControls,
      readCellCoords,
      refreshControls,
      showControlsForEdge,
    ]
  );

  const trackPointerRef = useRef(trackPointer);
  useIsomorphicLayoutEffect(() => {
    trackPointerRef.current = trackPointer;
  }, [trackPointer]);

  useEffect(() => {
    if (!wrapperEl || !tableEl) return undefined;

    const ownerWin = wrapperEl.ownerDocument.defaultView;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const releaseHeld = () => {
      clearHeldRef.current?.();
      clearHeldRef.current = null;
      heldRef.current = false;
      refreshControls();
    };

    const onPointerDownCapture = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        !target ||
        target.closest('[data-table-wrapper="true"]') !== wrapperEl
      ) {
        return;
      }
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (
        overlayRef.current?.contains(target) ||
        target.closest('[data-table-extend-bar]')
      ) {
        return;
      }
      heldRef.current = true;
      activeEdgeRef.current = null;
      hideControls();
      if (ownerWin && !clearHeldRef.current) {
        ownerWin.addEventListener('pointerup', releaseHeld, { once: true });
        ownerWin.addEventListener('pointercancel', releaseHeld, { once: true });
        clearHeldRef.current = () => {
          ownerWin.removeEventListener('pointerup', releaseHeld);
          ownerWin.removeEventListener('pointercancel', releaseHeld);
        };
      }
    };

    const onPointerEnter = () => {
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      wrapperEl.setAttribute('data-table-hovered', 'true');
    };

    const onPointerLeave = () => {
      pointerInsideRef.current = false;
      if (
        !heldRef.current &&
        !resizingRef.current &&
        !columnDragRef.current &&
        wrapperEl.closest('[data-editor-dragging]') === null
      ) {
        setHoveredRowKey(null);
      }
      clearTimeout(closeTimer);
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
      }
      closeTimer = setTimeout(() => {
        closeTimerRef.current = null;
        if (resizingRef.current || columnDragRef.current) return;
        wrapperEl.removeAttribute('data-table-hovered');
        paintTableIndicatorLine(hoverIndicatorRef.current, null);
        if (focusWithinRef.current || menuOpenRef.current) return;
        activeEdgeRef.current = null;
        refreshControls();
      }, TABLE_SURFACE_CLOSE_GRACE_MS);
      closeTimerRef.current = closeTimer;
    };

    const onPointerMove = (event: PointerEvent) => {
      trackPointerRef.current(event);
      if (
        event.buttons !== 0 ||
        heldRef.current ||
        resizingRef.current ||
        columnDragRef.current ||
        wrapperEl.closest('[data-editor-dragging]') !== null
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key], tr[data-node-key]'
      );
      if (rowEl && tableEl.contains(rowEl)) {
        const key =
          rowEl.getAttribute('data-editor-node-key') ??
          rowEl.getAttribute('data-node-key');
        if (key) {
          setHoveredRowKey((prev) => (prev === key ? prev : key));
        }
        return;
      }
      if (target.closest('[data-table-row-handle-slot="true"]')) return;
      if (
        target.closest('[data-table-portal-host], [data-table-overlay]') ||
        overlayRef.current?.contains(target)
      ) {
        let hitKey: NodeKey | null = null;
        for (const candidate of getContentTableRowsDom(tableEl)) {
          const rect = candidate.getBoundingClientRect();
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
            hitKey =
              candidate.getAttribute('data-editor-node-key') ??
              candidate.getAttribute('data-node-key');
            break;
          }
        }
        setHoveredRowKey((prev) => (prev === hitKey ? prev : hitKey));
        return;
      }
      setHoveredRowKey((prev) => (prev === null ? prev : null));
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!heldRef.current) return;
      heldRef.current = false;
      trackPointerRef.current(event);
    };

    wrapperEl.addEventListener('pointerdown', onPointerDownCapture, {
      capture: true,
    });
    wrapperEl.addEventListener('pointerenter', onPointerEnter);
    wrapperEl.addEventListener('pointerleave', onPointerLeave);
    wrapperEl.addEventListener('pointermove', onPointerMove, { passive: true });
    wrapperEl.addEventListener('pointerover', onPointerMove, { passive: true });
    wrapperEl.addEventListener('pointerup', onPointerUp);

    return () => {
      clearTimeout(closeTimer);
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      wrapperEl.removeEventListener('pointerdown', onPointerDownCapture, {
        capture: true,
      });
      wrapperEl.removeEventListener('pointerenter', onPointerEnter);
      wrapperEl.removeEventListener('pointerleave', onPointerLeave);
      wrapperEl.removeEventListener('pointermove', onPointerMove);
      wrapperEl.removeEventListener('pointerover', onPointerMove);
      wrapperEl.removeEventListener('pointerup', onPointerUp);
      if (ownerWin) {
        ownerWin.removeEventListener('pointerup', releaseHeld);
        ownerWin.removeEventListener('pointercancel', releaseHeld);
      }
      clearHeldRef.current = null;
      wrapperEl.removeAttribute('data-table-hovered');
    };
  }, [hideControls, refreshControls, tableEl, wrapperEl]);

  // Seed hoveredRowKey from initialHoveredRowKey or currently :hover row on mount/update
  useIsomorphicLayoutEffect(() => {
    if (initialHoveredRowKey) {
      setHoveredRowKey((prev) =>
        prev === initialHoveredRowKey ? prev : initialHoveredRowKey
      );
      return;
    }
    if (!tableEl) return;
    try {
      const hoveredRow = tableEl.querySelector<HTMLTableRowElement>(
        'tr[data-editor-node-key]:hover, tr[data-node-key]:hover'
      );
      const key = (hoveredRow?.getAttribute('data-editor-node-key') ??
        hoveredRow?.getAttribute('data-node-key')) as NodeKey | null;
      if (key) {
        setHoveredRowKey((prev) => (prev === key ? prev : key));
      }
    } catch {
      // Ignore environments without :hover selector support
    }
  }, [initialHoveredRowKey, tableEl]);

  // Seed hover from initialPointer on mount synchronously before first paint
  useIsomorphicLayoutEffect(() => {
    if (
      !initialPointer ||
      !wrapperEl ||
      !wrapperEl.contains(initialPointer.target)
    ) {
      return;
    }
    wrapperEl.setAttribute('data-table-hovered', 'true');
    trackPointerRef.current({
      buttons: 0,
      clientX: initialPointer.clientX,
      clientY: initialPointer.clientY,
      target: initialPointer.target,
    });
  }, [initialPointer, wrapperEl]);

  const closeColumnMenu = useCallback(() => {
    setColumnMenuOpen(false);
    setMenuOpen(false);
  }, [setMenuOpen]);

  const closeRowMenu = useCallback(() => {
    setRowMenuOpen(false);
    setMenuOpen(false);
  }, [setMenuOpen]);

  const openRowMenu = useCallback(
    (target: HTMLElement) => {
      let resolvedRowIndex: number | null = null;
      const tr = target.closest('tr');
      if (tr && tableEl) {
        const rows = getContentTableRowsDom(tableEl);
        const idx = rows.indexOf(tr);
        if (idx !== -1) resolvedRowIndex = idx;
      } else if (hoveredRowKey && element && editor) {
        for (let r = 0; r < element.children.length; r += 1) {
          const child = element.children[r];
          if (
            isElementNode(child) &&
            String(editor.read.key(child)) === String(hoveredRowKey)
          ) {
            resolvedRowIndex = r;
            break;
          }
        }
      }
      if (resolvedRowIndex === null && selectedSingleFullRow >= 0) {
        resolvedRowIndex = selectedSingleFullRow;
      }
      if (resolvedRowIndex !== null) {
        setActiveRowIndex(resolvedRowIndex);
        const loc = getTableLocation();
        if (editor && loc) {
          const entries = getRowEntriesFromMap(
            loc.element,
            loc.tablePath,
            resolvedRowIndex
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
      }
      if (editor) {
        setDismissedTableToolbar(editor, null);
      }
      setRowMenuOpen(true);
      setMenuOpen(true);
    },
    [
      editor,
      element,
      getTableLocation,
      hoveredRowKey,
      selectedSingleFullRow,
      setMenuOpen,
      tableEl,
    ]
  );

  const refresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const moveColumnInEditor = useCallback(
    (from: number, to: number): boolean => {
      if (!editor || readOnly) return false;
      const loc = getTableLocation();
      if (!loc || !canMoveTableColumn(loc.element, from, to)) return false;
      editor.tx((tx) => {
        for (let r = 0; r < loc.element.children.length; r += 1) {
          const row = loc.element.children[r];
          if (
            !isElementNode(row) ||
            from >= row.children.length ||
            to >= row.children.length
          ) {
            continue;
          }
          tx.moveNode([...loc.tablePath, r, from], [...loc.tablePath, r, to]);
        }
        const stored = loc.element.columnWidths ?? loc.element.colSizes;
        if (Array.isArray(stored) && stored.length > Math.max(from, to)) {
          const next = [...stored];
          const [moved] = next.splice(from, 1);
          next.splice(to, 0, moved);
          tx.setNodeProps(loc.tablePath, {
            colSizes: next,
            columnWidths: next,
          });
        }
      });
      setActiveColIndex(to);
      return true;
    },
    [editor, getTableLocation, readOnly]
  );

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
                createEmptyCell('', row.type === 'tr' ? 'td' : 'tableCell'),
              ]);
            }
          });
        }),
      deleteColumn: () =>
        withLoc((ed, loc) => {
          if (!isTableColumnSpanFree(loc.element, activeColIndex)) return;
          ed.use(BaseTablePlugin).do.deleteColumn(
            loc.tablePath,
            activeColIndex
          );
        }),
      distributeColumns: () =>
        withLoc((ed, loc) => {
          const m = TableMap.get(loc.element);
          if (m.width <= 0) return;
          const tableElForDistribute = tableRef.current;
          const totalWidth =
            (tableElForDistribute
              ? tableElForDistribute.getBoundingClientRect().width /
                getElementTransformScale(tableElForDistribute).x
              : 0) || m.width * 120;
          const evenWidth = Math.max(
            TABLE_SURFACE_MIN_COL_WIDTH,
            Math.floor(totalWidth / m.width)
          );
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
          if (!isTableColumnSpanFree(loc.element, colIdx)) return;
          ed.tx((tx) => {
            for (let r = 0; r < loc.element.children.length; r += 1) {
              const row = loc.element.children[r];
              if (!isElementNode(row) || colIdx >= row.children.length) {
                continue;
              }
              tx.insertNodes([...loc.tablePath, r], colIdx + 1, [
                cloneValue(row.children[colIdx]),
              ]);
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
      move: (direction) => {
        const targetCol =
          direction === 'next' ? activeColIndex + 1 : activeColIndex - 1;
        moveColumnInEditor(activeColIndex, targetCol);
      },
      select: () =>
        withLoc((ed, loc) => {
          const entries = getColumnEntriesFromMap(
            loc.element,
            loc.tablePath,
            activeColIndex
          );
          const paths = entries.map((e) => e.path);
          if (paths.length === 0) return;
          const lastPath = paths.at(-1) ?? paths[0];
          ed.tx((tx) => {
            tx.setSelection(
              buildGridSelection(loc.tablePath, paths, paths[0], lastPath)
            );
          });
          clearNativeSelectionPreservingFocus(
            ed.api?.dom?.editable?.() ?? null
          );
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
          let startIdx = 0;
          while (startIdx < rows.length) {
            const cells = rows[startIdx].children.filter(isElementNode);
            if (
              cells.length > 0 &&
              cells.every(
                (c) =>
                  c.type === 'th' || (c as TableCellElement).header === true
              )
            ) {
              startIdx += 1;
            } else {
              break;
            }
          }
          const sortable = rows.slice(startIdx);
          if (sortable.length <= 1) return;
          const entries = sortable.map((row, order) => {
            const cell = row.children[activeColIndex];
            const text = (cell ? getPlainText([cell]) : '').trim();
            return {
              blank: text.length === 0,
              order,
              parsed: text.length > 0 ? parseTableSortableNumber(text) : null,
              row,
              text,
            };
          });
          const nonEmpty = entries.filter((e) => !e.blank);
          const firstUnit = nonEmpty[0]?.parsed?.unit;
          const numericMode =
            nonEmpty.length > 0 &&
            firstUnit !== undefined &&
            nonEmpty.every(
              (e) => e.parsed !== null && e.parsed.unit === firstUnit
            );
          const sign = direction === 'desc' ? -1 : 1;
          const sorted = [...entries].sort((left, right) => {
            if (left.blank && right.blank) return left.order - right.order;
            if (left.blank) return 1;
            if (right.blank) return -1;
            const cmp =
              numericMode && left.parsed !== null && right.parsed !== null
                ? left.parsed.value - right.parsed.value
                : TABLE_SORT_COLLATOR.compare(left.text, right.text);
            if (cmp !== 0) return cmp * sign;
            return left.order - right.order;
          });
          if (!sorted.some((e, i) => e.order !== i)) return;
          ed.tx((tx) => {
            tx.removeNodes(loc.tablePath, startIdx, sortable.length);
            tx.insertNodes(
              loc.tablePath,
              startIdx,
              sorted.map((e) => cloneValue(e.row))
            );
          });
        }),
      toggleHeader: () =>
        withLoc((ed, loc) => {
          const entries = getColumnEntriesFromMap(
            loc.element,
            loc.tablePath,
            activeColIndex
          );
          if (entries.length === 0) return;
          const singleColEntries = entries.filter((e) => e.colSpan === 1);
          const targetEntries =
            singleColEntries.length > 0 ? singleColEntries : entries;
          const allHeader = targetEntries.every((entry) => {
            const row = loc.element.children[entry.physRow];
            if (!isElementNode(row)) return false;
            const cell = row.children[entry.physCol];
            return (
              isElementNode(cell) &&
              (cell.type === 'th' || (cell as TableCellElement).header === true)
            );
          });
          const nextHeader = !allHeader;
          ed.tx((tx) => {
            for (const entry of targetEntries) {
              const row = loc.element.children[entry.physRow];
              if (!isElementNode(row)) continue;
              const cell = row.children[entry.physCol];
              if (!isElementNode(cell)) continue;
              const isTdOrTh = cell.type === 'td' || cell.type === 'th';
              tx.setNodeProps(entry.path, {
                header: nextHeader,
                ...(isTdOrTh ? { type: nextHeader ? 'th' : 'td' } : {}),
              });
            }
          });
        }),
    };
  }, [activeColIndex, editor, getTableLocation, moveColumnInEditor, readOnly]);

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
              createEmptyRow(Math.max(1, row.children.length), {
                rowType: row.type === 'tr' ? 'tr' : 'tableRow',
              }),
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
          const entries = getRowEntriesFromMap(
            loc.element,
            loc.tablePath,
            activeRowIndex
          );
          const paths = entries.map((e) => e.path);
          if (paths.length === 0) return;
          const lastPath = paths.at(-1) ?? paths[0];
          ed.tx((tx) => {
            tx.setSelection(
              buildGridSelection(loc.tablePath, paths, paths[0], lastPath)
            );
          });
          clearNativeSelectionPreservingFocus(
            ed.api?.dom?.editable?.() ?? null
          );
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
          const cells = row.children.filter(isElementNode);
          if (cells.length === 0) return;
          const allHeader = cells.every(
            (cell) =>
              cell.type === 'th' || (cell as TableCellElement).header === true
          );
          const nextHeader = !allHeader;
          ed.tx((tx) => {
            for (let c = 0; c < row.children.length; c += 1) {
              const cell = row.children[c];
              if (!isElementNode(cell)) continue;
              const isTdOrTh = cell.type === 'td' || cell.type === 'th';
              tx.setNodeProps([...loc.tablePath, activeRowIndex, c], {
                header: nextHeader,
                ...(isTdOrTh ? { type: nextHeader ? 'th' : 'td' } : {}),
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
      activeEdgeRef.current = null;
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
      tableGridLocked,
    ]
  );

  const setOverlayNode = useCallback((node: HTMLDivElement | null) => {
    overlayRef.current = node;
  }, []);
  const setColumnResizeNode = useCallback((node: HTMLDivElement | null) => {
    columnResizeRef.current = node;
  }, []);
  const setRowResizeNode = useCallback((node: HTMLDivElement | null) => {
    rowResizeRef.current = node;
  }, []);
  const setColumnHandleNode = useCallback((node: HTMLDivElement | null) => {
    columnHandleRef.current = node;
  }, []);
  const setColumnInsertNode = useCallback((node: HTMLButtonElement | null) => {
    columnInsertRef.current = node;
  }, []);
  const setRowInsertNode = useCallback((node: HTMLButtonElement | null) => {
    rowInsertRef.current = node;
  }, []);
  const setDragIndicatorNode = useCallback((node: HTMLDivElement | null) => {
    dragIndicatorRef.current = node;
  }, []);
  const setHoverIndicatorNode = useCallback((node: HTMLDivElement | null) => {
    hoverIndicatorRef.current = node;
  }, []);
  const setRowHandleSlotNode = useCallback((node: HTMLDivElement | null) => {
    rowHandleSlotRef.current = node;
  }, []);

  const dragColumn = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      const drag = columnDragRef.current;
      if (drag?.pointerId !== event.pointerId) return;
      if (!drag.dragging) {
        if (Math.abs(event.clientX - drag.startX) < 4) return;
        drag.dragging = true;
        insertGapRef.current = { column: null, row: null };
        placeTableControlBox(columnResizeRef.current, null);
        placeTableControlBox(rowResizeRef.current, null);
        placeTableControlBox(columnInsertRef.current, null);
        placeTableControlBox(rowInsertRef.current, null);
        paintTableIndicatorLine(hoverIndicatorRef.current, null);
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
        dragIndicatorRef.current,
        tableRef.current,
        wrapperRef.current,
        drag.admitted
          ? controlColumnWidth +
              sumColumnWidths(widths, to > drag.from ? to + 1 : to)
          : null
      );
    },
    [columnAtClientX, controlColumnWidth, getRenderedWidths, getTableLocation]
  );

  const endColumnDrag = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>, commit: boolean) => {
      const drag = columnDragRef.current;
      if (drag?.pointerId !== event.pointerId) return;
      columnDragRef.current = null;
      if (!drag.dragging) return;
      if (commit) {
        suppressColumnClickRef.current = true;
        setTimeout(() => {
          suppressColumnClickRef.current = false;
        }, 0);
      }
      paintTableIndicatorLine(dragIndicatorRef.current, null);
      if (commit && drag.admitted) {
        const to = columnAtClientX(event.clientX) ?? drag.to;
        if (to !== drag.from) {
          moveColumnInEditor(drag.from, to);
        }
      }
      refreshControls();
    },
    [columnAtClientX, moveColumnInEditor, refreshControls]
  );

  const finishExtendDrag = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>, commit: boolean) => {
      const drag = extendDragRef.current;
      if (!drag) {
        setExtendPreview(null);
        return;
      }
      if (drag.pointerId !== event.pointerId) return;
      extendDragRef.current = null;
      setExtendPreview(null);
      if (!drag.dragging) return;
      if (commit) {
        suppressExtendClickRef.current = true;
        setTimeout(() => {
          suppressExtendClickRef.current = false;
        }, 0);
        if (drag.delta !== 0) {
          extendAxis(drag.axis, drag.delta);
        }
      }
    },
    [extendAxis]
  );

  const getAxisAnchor = useCallback<TableControlsResult['getAxisAnchor']>(
    (axis, index) => {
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
    [editor, getTableLocation]
  );

  const controls = useMemo<TableControlsResult>(
    () => ({
      authoredPreview,
      columnCount,
      columnHandleContainerProps: {
        ref: setColumnHandleNode,
      },
      columnHandleProps: {
        onClick: (event) => {
          if (event.detail > 0 && suppressColumnClickRef.current) {
            suppressColumnClickRef.current = false;
            return;
          }
          suppressColumnClickRef.current = false;
          const colIndex =
            placedRef.current?.gripCol ?? selectedColumnIndex ?? activeColIndex;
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
              cellPaths: controls.getColumnCellPaths(colIndex),
              colIndex,
              deleteTarget: controls.getColumnDeleteTarget(colIndex),
              insertAfter: controls.getColumnInsertTarget(colIndex, false),
              insertBefore: controls.getColumnInsertTarget(colIndex, true),
              rtl: isRtlDomElement(tableRef.current),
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
          const from = placedRef.current?.gripCol ?? selectedColumnIndex;
          suppressColumnClickRef.current = false;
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
          columnDragRef.current = {
            admitted: false,
            dragging: false,
            from,
            pointerId: event.pointerId,
            startX: event.clientX,
            to: from,
          };
        },
        onPointerMove: dragColumn,
        onPointerUp: (event) => endColumnDrag(event, true),
      },
      columnResizeProps: {
        'data-table-resize-handle': 'column-end',
        onDoubleClick: (event) => {
          const colIndex = placedRef.current?.colIndex;
          if (!columnsResizable || colIndex === undefined) return;
          // native-override: auto-fit column width on handle double-click without triggering native word selection
          event.preventDefault();
          event.stopPropagation();
          autoFitColumn(colIndex);
        },
        onKeyDown: (event) => {
          const t = tableRef.current;
          const colIndex = placedRef.current?.colIndex;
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
          const colIndex = placedRef.current?.colIndex;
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
      getColumnCellPaths: (colIndex) => {
        const loc = getTableLocation();
        if (!loc) return [];
        return getColumnEntriesFromMap(
          loc.element,
          loc.tablePath,
          colIndex
        ).map((e) => e.path);
      },
      getColumnDeleteTarget: (colIndex) => {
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
      },
      getColumnInsertTarget: (colIndex, before) => {
        const loc = getTableLocation();
        if (!loc || colIndex < 0) return null;
        return [...loc.tablePath, 0, before ? colIndex : colIndex + 1];
      },
      getExtendBarProps: (axis) => ({
        'data-table-extend-bar': axis,
        disabled: readOnly,
        onClick: (event) => {
          if (event.detail > 0 && suppressExtendClickRef.current) {
            suppressExtendClickRef.current = false;
            return;
          }
          suppressExtendClickRef.current = false;
          activeEdgeRef.current = null;
          hideControls();
          extendAxis(axis, 1);
        },
        onLostPointerCapture: (event) => finishExtendDrag(event, false),
        onPointerCancel: (event) => finishExtendDrag(event, false),
        onPointerDown: (event) => {
          if (readOnly || event.button !== 0 || !event.isPrimary) return;
          const rtl = Boolean(
            axis === 'column' && isRtlDomElement(tableRef.current)
          );
          suppressExtendClickRef.current = false;
          setExtendPreview(null);
          event.currentTarget.setPointerCapture?.(event.pointerId);
          extendDragRef.current = {
            axis,
            delta: 0,
            dragging: false,
            pointerId: event.pointerId,
            rtl,
            startPos: axis === 'row' ? event.clientY : event.clientX,
          };
        },
        onPointerMove: (event) => {
          const drag = extendDragRef.current;
          if (drag?.pointerId !== event.pointerId || drag.axis !== axis) return;
          const cur = axis === 'row' ? event.clientY : event.clientX;
          const scale = getElementTransformScale(wrapperRef.current);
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
            const gap = insertGapRef.current.column;
            const insertAt = gap
              ? gap.before
                ? gap.colIndex
                : gap.colIndex + 1
              : activeColIndex + 1;
            cmds.insertColumn(loc.tablePath, insertAt);
          } else {
            const gap = insertGapRef.current.row;
            const insertAt = gap
              ? gap.before
                ? gap.rowIndex
                : gap.rowIndex + 1
              : activeRowIndex + 1;
            cmds.insertRow(loc.tablePath, insertAt);
          }
          focusWithinRef.current = false;
          hideControls();
        },
        onMouseDown: (event) => {
          // native-override: preserve editor focus and selection when clicking table row or column insert button
          event.preventDefault();
        },
        ref: axis === 'column' ? setColumnInsertNode : setRowInsertNode,
        type: 'button',
      }),
      getPlaced: () => placedRef.current,
      gridLocked: effectiveGridLocked,
      hasMultiRowSelection,
      hoverIndicatorProps: {
        ref: setHoverIndicatorNode,
      },
      overlayProps: {
        'data-foreign-surface': 'table-controls',
        onBlur: (event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            focusWithinRef.current = false;
            if (!pointerInsideRef.current) activeEdgeRef.current = null;
            refreshControls();
          }
        },
        onFocus: () => {
          focusWithinRef.current = true;
        },
        ref: setOverlayNode,
      },
      refresh,
      resolveAxisIndex: (axis, anchor, fallback) => {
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
          const t = tableRef.current;
          const rowIndex = placedRef.current?.rowIndex;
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
          const rowIndex = placedRef.current?.rowIndex;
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
    }),
    [
      activeColIndex,
      activeRowIndex,
      custom,
      authoredPreview,
      autoFitColumn,
      columnCount,
      columnMenuOpen,
      columnsResizable,
      commitColumnWidths,
      commitRowHeight,
      computeResizedColumnWidths,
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
      refresh,
      refreshControls,
      rowCount,
      rowsResizable,
      selectedColumnIndex,
      setColumnHandleNode,
      setColumnInsertNode,
      setColumnResizeNode,
      setDragIndicatorNode,
      setHoverIndicatorNode,
      setMenuOpen,
      setOverlayNode,
      setRowInsertNode,
      setRowResizeNode,
      startResizeSession,
      suggesting,
      tableGridLocked,
    ]
  );

  // Active row key & element resolution (hover, open menu, or full-row selection)
  const selectedRowKey = useMemo(() => {
    if (!editor || !element || selectedSingleFullRow < 0) return null;
    const rowNode = element.children[selectedSingleFullRow];
    return rowNode && isElementNode(rowNode) ? editor.read.key(rowNode) : null;
  }, [editor, element, selectedSingleFullRow]);

  const menuOpenRowKey = useMemo(() => {
    if (!rowMenuOpen || !editor || !element) return null;
    const rowNode = element.children[activeRowIndex];
    return rowNode && isElementNode(rowNode) ? editor.read.key(rowNode) : null;
  }, [activeRowIndex, editor, element, rowMenuOpen]);

  const activeRowKey = isResizing
    ? null
    : (menuOpenRowKey ?? hoveredRowKey ?? selectedRowKey);

  const activeRowElement = useMemo<TableRowElement | null>(() => {
    if (!activeRowKey || !element || !editor) return null;
    for (const child of element.children) {
      if (
        isElementNode(child) &&
        String(editor.read.key(child)) === String(activeRowKey)
      ) {
        return child as TableRowElement;
      }
    }
    return null;
  }, [activeRowKey, editor, element]);

  // Position rowHandleSlotProps at active row vertical center
  useIsomorphicLayoutEffect(() => {
    const slotEl = rowHandleSlotRef.current;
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
  }, [activeRowElement, activeRowKey, element, tableEl, wrapperEl]);

  const colSpanFree = element
    ? isTableColumnSpanFree(element, activeColIndex)
    : false;
  const tableRtl = isRtlDomElement(tableEl);

  const columnMenu: TableColumnMenuState | null = columnMenuOpen
    ? {
        anchor: getAxisAnchor('column', activeColIndex),
        canClear: !readOnly,
        canColor: !readOnly,
        canDelete: !readOnly && columnCount > 1 && colSpanFree,
        canDistribute: !readOnly && columnCount > 1,
        canDuplicate: !readOnly && colSpanFree,
        canHeader: !readOnly,
        canInsertAfter: !readOnly,
        canInsertBefore: !readOnly,
        canSort:
          !readOnly && Boolean(enableSort) && rowCount > 1 && colSpanFree,
        colIndex: activeColIndex,
        isHeader: false,
        next:
          activeColIndex + 1 < columnCount &&
          Boolean(
            element &&
            canMoveTableColumn(element, activeColIndex, activeColIndex + 1)
          ),
        previous:
          activeColIndex > 0 &&
          Boolean(
            element &&
            canMoveTableColumn(element, activeColIndex, activeColIndex - 1)
          ),
        rtl: tableRtl,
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
        rtl: tableRtl,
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

/** Computes enabled commands, alignment, and formatting state for a table toolbar. */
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
  const toolbarVersion = useTableCommitVersion(editor, [
    'selection',
    'structure',
    'properties',
    'replace',
  ]);
  const location = useMemo(() => {
    void toolbarVersion;
    return editor ? resolveTableLocation(editor, tableNodeKey) : null;
  }, [editor, tableNodeKey, toolbarVersion]);

  const refreshRtl = useCallback(() => {
    if (typeof document !== 'undefined') {
      const dir = document.documentElement.dir || document.body?.dir || '';
      setRtl(dir.toLowerCase() === 'rtl');
    }
  }, []);

  const element = location?.element ?? null;
  const isFloatingMode = options.singleCell !== undefined;
  const {
    authoredPreview,
    canSubdivideSelection,
    canUnmergeSelection,
    gridLocked: tableGridLocked,
    lockState,
  } = useEditorSelector(
    (innerEditor) => {
      const viewState = readAuthoredViewState(innerEditor);
      const liveTable =
        resolveTableLocation(innerEditor, tableNodeKey)?.element ?? null;
      const tablePlugin = innerEditor.plugin(BaseTablePlugin);
      const tableApi = tablePlugin.installed ? tablePlugin.api : null;
      const nextLockState = tableApi
        ? tableApi.lockState(
            isFloatingMode && liveTable ? { at: liveTable } : undefined
          )
        : UNLOCKED_TABLE_LOCK_STATE;
      const nextCanSubdivide =
        !tableApi || options.singleCell === false
          ? false
          : tableApi.canSplit({ columns: 2 });
      const nextCanUnmerge = tableApi ? tableApi.canSplit() : false;
      return {
        authoredPreview: viewState.authoredPreview,
        canSubdivideSelection: nextCanSubdivide,
        canUnmergeSelection: nextCanUnmerge,
        gridLocked: isTableGridLocked(liveTable),
        lockState: nextLockState,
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
        a.canSubdivideSelection === b.canSubdivideSelection &&
        a.canUnmergeSelection === b.canUnmergeSelection &&
        a.gridLocked === b.gridLocked &&
        tableLockStateEqual(a.lockState, b.lockState),
    }
  );
  const map = useMemo(
    () => (element ? TableMap.get(element) : null),
    [element]
  );
  const tableSelected = location !== null;
  const isDisabled = readOnly || authoredPreview;
  const effectiveGridLocked = readOnly || tableGridLocked;
  const canMutateTable = tableSelected && !tableGridLocked && !isDisabled;
  const axisGate = isFloatingMode
    ? !isDisabled && tableSelected
    : canMutateTable;
  const splitGate = isFloatingMode
    ? Boolean(options.singleCell) && !isDisabled && tableSelected
    : canMutateTable;
  const mergeGate = isFloatingMode
    ? !options.singleCell && !isDisabled && tableSelected
    : canMutateTable;
  const unmergeGate = isFloatingMode
    ? !isDisabled && tableSelected
    : canMutateTable;
  const canDeleteRow =
    axisGate && (map?.height ?? 0) > 1 && !lockState.rowDeleteLocked;
  const canDeleteCol =
    axisGate && (map?.width ?? 0) > 1 && !lockState.columnDeleteLocked;
  const canSort =
    canMutateTable && (map?.height ?? 0) > 1 && !lockState.sortLocked;
  const canSplitRows =
    splitGate && canSubdivideSelection && !lockState.splitCellRowsLocked;
  const canSplitColumns =
    splitGate && canSubdivideSelection && !lockState.splitCellColumnsLocked;
  const canSplitCell = canSplitRows || canSplitColumns;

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
      if (
        isDisabled ||
        !tableSelected ||
        !editor ||
        (readActiveTableSelection(editor)?.cells.length ?? 0) !== 1
      ) {
        return;
      }
      action();
    },
    [editor, isDisabled, tableSelected]
  );

  return {
    authoredPreview,
    canAlignCell: canMutateTable && !lockState.cellFormatLocked,
    canDeleteCol,
    canDeleteRow,
    canDeleteTable: axisGate && !lockState.tableContainsLocked,
    canFormatCell:
      !effectiveGridLocked && !isDisabled && !lockState.cellFormatLocked,
    canInsertColAfter: axisGate && !lockState.columnInsertAfterLocked,
    canInsertColBefore: axisGate && !lockState.columnInsertBeforeLocked,
    canInsertRowAfter: axisGate && !lockState.rowInsertAfterLocked,
    canInsertRowBefore: axisGate && !lockState.rowInsertBeforeLocked,
    canMerge: mergeGate && !lockState.selectionContentLocked,
    canMutateTable,
    canSort,
    canSplitCell,
    canSplitColumns,
    canSplitRows,
    canStyleTable: canMutateTable && !lockState.tableLocked,
    canUnmerge: unmergeGate && canUnmergeSelection && !lockState.unmergeLocked,
    copied,
    copy,
    element,
    gridLocked: effectiveGridLocked,
    installed: Boolean(editor?.plugin(BaseTablePlugin).installed),
    isDisabled,
    lockState,
    readOnly,
    refreshRtl,
    rtl,
    runSingleCellAction,
    tableSelected,
  };
}

export type { TableResize };
