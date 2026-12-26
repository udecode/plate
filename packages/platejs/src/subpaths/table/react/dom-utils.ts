import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  AuthoredPolicyPort,
  childrenGet,
  type Editor,
  getEditableElement,
  isElementNode,
  nodeGet,
  type NodeKey,
  nodeKey as plateNodeKey,
  nodesGet,
  type Path,
  resolveDOMNode,
  type Selection,
  selectionGet,
} from '../../../core';
import { getEditorViewAuthored } from '../../../core/scope';
import { observeElementResizeSet } from '../../../dom/clip-rect';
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
import { readStoredTableWidths } from '../../../features/table/table-map';
import type { ResolvedTableLocation, TableNodeKey } from './types';

export const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

export const getEditorEditable = (editor: Editor): HTMLElement | null =>
  getEditableElement(editor) ?? null;

export const isRtlDomElement = (el: HTMLElement | null | undefined): boolean =>
  Boolean(
    el?.ownerDocument?.defaultView?.getComputedStyle?.(el)?.direction === 'rtl'
  );

export function tableLockStateEqual(
  a: TableLockState,
  b: TableLockState
): boolean {
  if (a === b) return true;
  for (const key of Object.keys(a) as Array<keyof TableLockState>) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export const observeTableElementResize = (
  targets: ReadonlyArray<Element | null | undefined>,
  listener: () => void
): (() => void) => observeElementResizeSet(targets, listener);

export function readActiveTableSelection(
  editor: Editor
): TableSelection | null {
  try {
    return tableSelection(editor);
  } catch {
    return null;
  }
}

export function findTableHostFromEl(el: Element) {
  const wrapperEl = el.closest<HTMLDivElement>('[data-table-wrapper="true"]');
  const hostEl =
    wrapperEl?.closest<HTMLElement>('[data-editor-node-key]') ??
    wrapperEl?.closest<HTMLElement>('[data-widget-key]') ??
    null;
  const rawKey = (hostEl?.getAttribute('data-editor-node-key') ??
    hostEl?.getAttribute('data-widget-key')) as NodeKey | null;
  return wrapperEl && rawKey ? { hostEl, rawKey, wrapperEl } : null;
}

export function resolveSelectionAnchorFocusPaths(
  editor: Editor,
  view: TableSelection
): readonly [Path, Path] | null {
  let anchorPath: Path | null = null;
  let focusPath: Path | null = null;
  for (const [cell, cellPath] of view.cells) {
    const k =
      plateNodeKey(editor, cell, view.root) ??
      plateNodeKey(editor, cellPath, view.root);
    if (k === view.anchor) anchorPath = cellPath;
    if (k === view.focus) focusPath = cellPath;
  }
  anchorPath ??= view.cells[0]?.[1] ?? null;
  focusPath ??= view.cells.at(-1)?.[1] ?? anchorPath;
  return anchorPath && focusPath ? [anchorPath, focusPath] : null;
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
  if (!map.cellCount) return [];
  const ord1 = map.ordinalAtPhysical(r1, c1);
  const ord2 = map.ordinalAtPhysical(r2, c2);
  if (ord1 < 0 || ord2 < 0) return [];
  const paths: Path[] = [];
  map.forEachCellInRect(map.expandCellPair(ord1, ord2), (_, r, physCol) =>
    paths.push([...tablePath, r, physCol])
  );
  return paths;
}

export function collectAllTableCellPaths(
  table: TableElement,
  tablePath: Path
): Path[] {
  const paths: Path[] = [];
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isElementNode(row)) continue;
    for (let c = 0; c < row.children.length; c += 1) {
      if (isElementNode(row.children[c])) paths.push([...tablePath, r, c]);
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
  if (domSel && domSel.rangeCount > 0) clearDOMSelection(domSel);
}

export const escapeTableAttrValue = (value: string): string =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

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
  if (
    resolved instanceof HTMLElement &&
    resolved.isConnected &&
    resolved.getAttribute('data-editor-node-key') === nodeKey &&
    (!editable || editable.contains(resolved))
  ) {
    return resolved;
  }
  return (
    editable?.querySelector<HTMLElement>(
      `[data-editor-node-key="${escapeTableAttrValue(String(nodeKey))}"]`
    ) ?? null
  );
}

export function buildGridSelection(
  tablePath: Path,
  paths: readonly Path[],
  anchorPath: Path,
  focusPath: Path,
  root?: string
): Selection {
  const depth = tablePath.length;
  return {
    anchorCell: [anchorPath[depth] ?? 0, anchorPath[depth + 1] ?? 0] as const,
    anchorCellPath: anchorPath,
    anchorPath,
    focusCell: [focusPath[depth] ?? 0, focusPath[depth + 1] ?? 0] as const,
    focusCellPath: focusPath,
    focusPath,
    kind: 'grid',
    paths,
    tablePath,
    ...(root ? { root } : {}),
  } as unknown as Selection;
}

const DEFAULT_AUTHORED_VIEW = {
  authoredPreview: false,
  previewMode: null,
  suggesting: false,
} as const;

export function readAuthoredViewState(editor: Editor | null | undefined) {
  if (!editor) return DEFAULT_AUTHORED_VIEW;
  try {
    const port = editor.getPort(AuthoredPolicyPort) as
      | {
          readonly getMode: () => 'editing' | 'suggesting';
          readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
        }
      | undefined;
    const viewAuthored = getEditorViewAuthored(editor);
    if (!port && !viewAuthored) return DEFAULT_AUTHORED_VIEW;
    const vm = port?.getViewMode?.() ?? 'raw';
    const av =
      viewAuthored ??
      (vm === 'accepted' || vm === 'proposed'
        ? { preview: vm }
        : { intent: port?.getMode() === 'suggesting' ? 'propose' : 'edit' });
    const rawPreview =
      'preview' in av
        ? (av as { readonly preview?: unknown }).preview
        : undefined;
    const previewMode =
      typeof rawPreview === 'string' && rawPreview.length > 0
        ? rawPreview
        : null;
    const intent =
      previewMode === null && 'intent' in av
        ? (av as { readonly intent?: unknown }).intent
        : undefined;
    return {
      authoredPreview: previewMode !== null,
      previewMode,
      suggesting: intent === 'propose',
    };
  } catch {
    return DEFAULT_AUTHORED_VIEW;
  }
}

export function getLogicalFirstRowColumnCount(element: TableElement): number {
  const firstRow = element.children[0];
  if (!isElementNode(firstRow)) return 0;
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
  const stored = readStoredTableWidths(element);
  const cols =
    getLogicalFirstRowColumnCount(element) || TableMap.get(element).width;
  const previewMode =
    previewModeOverride !== undefined
      ? previewModeOverride
      : readAuthoredViewState(editor).previewMode;
  if (previewMode !== 'accepted') {
    const before = getPendingColumnWidthsBefore(element, cols);
    if (
      before &&
      (cols <= 0 || before.length === cols) &&
      (!stored || stored.length < cols || before.length === cols)
    ) {
      return before;
    }
  }
  return stored?.every((w): w is number => w !== null) ? stored : undefined;
}

export const sameWidthArrays = (
  left: readonly number[] | undefined,
  right: readonly number[] | undefined
): boolean =>
  left === right ||
  Boolean(
    left &&
    right &&
    left.length === right.length &&
    left.every((v, i) => v === right[i])
  );

export function sameTableSummary(
  left: TableElement | null | undefined,
  right: TableElement | null | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right || left.children.length !== right.children.length) {
    return false;
  }
  const lk = Object.keys(left).filter((k) => k !== 'children');
  const rk = Object.keys(right).filter((k) => k !== 'children');
  if (lk.length !== rk.length) return false;
  for (const key of lk) {
    const lv = (left as Record<string, unknown>)[key];
    const rv = (right as Record<string, unknown>)[key];
    if (lv === rv) continue;
    if (
      !Array.isArray(lv) ||
      !Array.isArray(rv) ||
      lv.length !== rv.length ||
      !lv.every((v, i) => v === rv[i])
    ) {
      return false;
    }
  }
  for (let r = 0; r < left.children.length; r += 1) {
    const lr = left.children[r];
    const rr = right.children[r];
    if (lr === rr) continue;
    if (
      !isElementNode(lr) ||
      !isElementNode(rr) ||
      lr.children.length !== rr.children.length ||
      (lr as { readonly authored?: unknown }).authored !==
        (rr as { readonly authored?: unknown }).authored
    ) {
      return false;
    }
    for (let c = 0; c < lr.children.length; c += 1) {
      const lc = lr.children[c];
      const rc = rr.children[c];
      if (lc === rc) continue;
      if (
        !isElementNode(lc) ||
        !isElementNode(rc) ||
        lc.type !== rc.type ||
        (lc as TableCellElement).colSpan !== (rc as TableCellElement).colSpan ||
        (lc as TableCellElement).rowSpan !== (rc as TableCellElement).rowSpan ||
        (lc as { readonly authored?: unknown }).authored !==
          (rc as { readonly authored?: unknown }).authored
      ) {
        return false;
      }
    }
  }
  return true;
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
  const keyStr =
    targetKey !== undefined && targetKey !== null ? String(targetKey) : null;
  const walk = (
    nodes: readonly unknown[],
    prefix: Path
  ): readonly [TableElement, Path] | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      if (
        node.type === 'table' &&
        ((targetElement && node === targetElement) ||
          (keyStr !== null &&
            (String(plateNodeKey(editor, path)) === keyStr ||
              (typeof node.id === 'string' && node.id === keyStr))))
      ) {
        return [node as TableElement, path];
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
  const sel = selectionGet(editor);
  const selPath = !sel
    ? null
    : 'anchor' in sel && Array.isArray(sel.anchor?.path)
      ? sel.anchor.path
      : 'paths' in sel && Array.isArray(sel.paths) && sel.paths.length > 0
        ? sel.paths[0]
        : sel.kind === 'grid'
          ? [...sel.tablePath, sel.anchorCell[0], sel.anchorCell[1]]
          : null;

  let tableEntry: readonly [TableElement, Path] | null = null;
  let rowIndex = 0;
  let colIndex = 0;
  if (selPath) {
    for (let depth = selPath.length; depth >= 1; depth -= 1) {
      const prefix = selPath.slice(0, depth);
      const node = nodeGet(editor, prefix);
      if (!isElementNode(node) || node.type !== 'table') continue;
      const key = plateNodeKey(editor, prefix);
      if (
        tableNodeKey == null ||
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
  if (!tableEntry && (tableNodeKey !== undefined || elementHint)) {
    tableEntry = findTablePathByKeyOrElement(editor, tableNodeKey, elementHint);
  }
  if (!tableEntry) return null;

  const [element, tablePath] = tableEntry;
  const rowNode = element.children[rowIndex];
  const cellNode = isElementNode(rowNode) ? rowNode.children[colIndex] : null;
  return {
    cellElement: isElementNode(cellNode)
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
) {
  const map = TableMap.get(element);
  if (rowIndex < 0 || rowIndex >= map.height) return [];
  const rect = map.expandRect(rowIndex, 0, rowIndex + 1, map.width);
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
  for (let r = rect.startRow; r < rect.endRow; r += 1) {
    for (let c = 0; c < map.width; c += 1) {
      const ord = map.ordinalAt(r, c);
      if (ord < 0 || seen.has(ord)) continue;
      seen.add(ord);
      const physRow = map.cellRows[ord];
      const physCol = map.cellPhysCols[ord];
      out.push({
        col: map.cellCols[ord],
        colSpan: map.cellColSpans[ord],
        path: [...tablePath, physRow, physCol],
        physCol,
        physRow,
        row: physRow,
        rowSpan: map.cellRowSpans[ord],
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
    (onStoreChange: () => void) =>
      editor
        ? editor.subscribeCommit(({ changed }) => {
            if (changed.hasAny(...kindsRef.current)) {
              versionRef.current += 1;
              onStoreChange();
            }
          })
        : NOOP_UNSUB,
    [editor]
  );
  return useSyncExternalStore(
    subscribe,
    () => versionRef.current,
    () => versionRef.current
  );
}
