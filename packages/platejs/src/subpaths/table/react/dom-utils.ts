import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  AuthoredPolicyPort,
  type Editor,
  isElementNode,
  type NodeKey,
  type Path,
  type Selection,
  childrenGet,
  nodeGet,
  nodeKey as plateNodeKey,
  nodesGet,
  resolveDOMNode,
  selectionGet,
} from '../../../core';
import { getEditorViewAuthored } from '../../../core/scope';
import { clearDOMSelection } from '../../../dom/selection-writes';
import {
  type TableCellElement,
  type TableElement,
  type TableLockState,
  TableMap,
  type TableSelection,
  tableSelection,
} from '../../../features/table';
import { getPendingColumnWidthsBefore } from '../../../features/table/presentation.internal';
import type { ResolvedTableLocation, TableNodeKey } from './types';

export const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function isRtlDomElement(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  return (
    el.ownerDocument?.defaultView?.getComputedStyle?.(el)?.direction === 'rtl'
  );
}

export function tableLockStateEqual(
  a: TableLockState,
  b: TableLockState
): boolean {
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

export const observeTableElementResize = (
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

export function readActiveTableSelection(
  editor: Editor
): TableSelection | null {
  try {
    return tableSelection(editor);
  } catch {
    return null;
  }
}

export function buildPhysicalToOrdinalMap(map: TableMap): Map<string, number> {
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

export function expandRectangularCellPaths(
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

export function collectAllTableCellPaths(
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

export function clearNativeSelectionPreservingFocus(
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

export function escapeTableAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

export function resolveTableDomNode(
  editor: Editor,
  editable: HTMLElement | null,
  nodeKey: NodeKey,
  node?: unknown
): HTMLElement | null {
  const resolved =
    (node ? resolveDOMNode(editor, node) : null) ??
    resolveDOMNode(editor, nodeKey) ??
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

export function buildGridSelection(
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

export function readAuthoredViewState(editor: Editor | null | undefined): {
  readonly authoredPreview: boolean;
  readonly previewMode: string | null;
  readonly suggesting: boolean;
} {
  if (!editor) {
    return { authoredPreview: false, previewMode: null, suggesting: false };
  }
  try {
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode: () => 'editing' | 'suggesting';
          readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
        }
      | undefined;
    const viewAuthored = getEditorViewAuthored(editor);
    if (!authoredPort && !viewAuthored) {
      return { authoredPreview: false, previewMode: null, suggesting: false };
    }
    const authoredView =
      viewAuthored ??
      (() => {
        const vm = authoredPort?.getViewMode?.() ?? 'raw';
        if (vm === 'accepted' || vm === 'proposed') return { preview: vm };
        const mode = authoredPort?.getMode() ?? 'editing';
        return mode === 'suggesting'
          ? { intent: 'propose' }
          : { intent: 'edit' };
      })();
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

export function getLogicalFirstRowColumnCount(element: TableElement): number {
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

export function resolveDisplayTableColumnWidths(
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

export function sameWidthArrays(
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

export function sameTableSummary(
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

function getSelectionPrimaryPath(editor: Editor): Path | null {
  const sel = selectionGet(editor);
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

export function findTablePathByKeyOrElement(
  editor: Editor,
  targetKey?: TableNodeKey | null,
  targetElement?: TableElement | null
): readonly [TableElement, Path] | null {
  if (targetKey !== undefined && targetKey !== null) {
    const entry = nodesGet(editor, targetKey);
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
        const key = plateNodeKey(editor, path);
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
  return walk(childrenGet(editor), []);
}

export function resolveTableLocation(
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
      const node = nodeGet(editor, prefix);
      if (node && isElementNode(node) && node.type === 'table') {
        const key = plateNodeKey(editor, prefix);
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
    tableKey: plateNodeKey(editor, tablePath),
    tablePath,
  };
}

export function getRowEntriesFromMap(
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

const NOOP_UNSUB = () => {};

export function useTableCommitVersion(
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
