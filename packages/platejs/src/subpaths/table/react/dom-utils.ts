import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import {
  allBlocks,
  blocksIn,
  byId,
  type Editor,
  elementOf,
  getPluginStore,
  getPluginViewStore,
  hasEdits,
  isElementNode,
  isTextblock,
  type NodeJSON,
  type NodeKey,
  point,
  type Point,
  type Reader,
  span,
  stateOf,
} from '../../../core';
import {
  focusEditor,
  getEditableElement,
  mountedOf,
  resolveDOMNode,
} from '../../../dom';
import {
  openTableGrid,
  type TableCellElement,
  type TableCellSlot,
  type TableElement,
  type TableLockState,
  TableMap,
  type TableSelection,
  tableSelection,
} from '../../../features/table';
import {
  collectGridCellsInRect,
  findCellSlotInGrid,
  resolveCellBlock,
  resolveTableBlock,
} from '../../../features/table/grid';
import { readStoredTableWidths } from '../../../features/table/table-map';
import type { ResolvedTableLocation, TableNodeKey } from './types';

interface AuthoredMarkLike {
  readonly before?: unknown;
  readonly change?: unknown;
  readonly key?: unknown;
  readonly kind?: unknown;
}

function getNodeAuthoredMarks(node: unknown): readonly AuthoredMarkLike[] {
  if (!node || typeof node !== 'object') return [];
  const raw = (node as { readonly authored?: unknown }).authored;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw as readonly AuthoredMarkLike[];
}

function isPositiveWidthArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((w) => typeof w === 'number' && Number.isFinite(w) && w > 0)
  );
}

function getPendingColumnWidthsBefore(
  element: TableElement,
  renderedColumnCount: number
): readonly number[] | null {
  const marks = getNodeAuthoredMarks(element);
  if (marks.length === 0) return null;
  let fallback: readonly number[] | null = null;
  for (const mark of marks) {
    if (
      mark.kind !== 'format' ||
      (mark.key !== 'columnWidths' && mark.key !== 'colSizes')
    ) {
      continue;
    }
    if (isPositiveWidthArray(mark.before)) {
      if (
        renderedColumnCount > 0 &&
        mark.before.length === renderedColumnCount
      ) {
        return mark.before;
      }
      if (fallback === null) fallback = mark.before;
    }
  }
  return fallback;
}

export function isTableGridLocked(
  table: TableElement | null | undefined,
  skipDeletedRows = false
): boolean {
  if (!table) return false;
  const tableMarks = getNodeAuthoredMarks(table);
  const own = new Set<string>();
  for (const mark of tableMarks) {
    if (mark.kind === 'delete') return true;
    if (mark.kind === 'insert' && typeof mark.change === 'string') {
      own.add(mark.change);
    }
  }
  for (const mark of tableMarks) {
    if (
      mark.kind === 'format' &&
      (typeof mark.change !== 'string' || !own.has(mark.change))
    ) {
      return true;
    }
  }
  const hasForeignPendingMark = (node: unknown): boolean => {
    const marks = getNodeAuthoredMarks(node);
    for (const mark of marks) {
      if (
        mark.kind !== 'insert' &&
        mark.kind !== 'delete' &&
        mark.kind !== 'format'
      ) {
        continue;
      }
      if (typeof mark.change !== 'string' || !own.has(mark.change)) return true;
    }
    return false;
  };
  for (const row of table.children) {
    if (!isElementNode(row)) continue;
    if (
      skipDeletedRows &&
      getNodeAuthoredMarks(row).some((mark) => mark.kind === 'delete')
    ) {
      continue;
    }
    if (hasForeignPendingMark(row)) return true;
    for (const cell of row.children) {
      if (!isElementNode(cell)) continue;
      if (hasForeignPendingMark(cell)) return true;
    }
  }
  return false;
}

export const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

export const getEditorEditable = (
  editor: Editor,
  root?: string
): HTMLElement | null =>
  mountedOf(editor, root ? { root } : undefined)?.host ??
  getEditableElement(editor) ??
  null;

export function useTableEditableElement(
  editor: Editor | null
): HTMLElement | null {
  return useSyncExternalStore(
    (cb) => (editor ? editor.subscribe(cb) : NOOP_UNSUB),
    () => (editor ? getEditorEditable(editor) : null),
    () => null
  );
}

export const isRtlDomElement = (el: HTMLElement | null | undefined): boolean =>
  Boolean(
    el?.ownerDocument?.defaultView?.getComputedStyle?.(el)?.direction === 'rtl'
  );

export function pointEquals(a: Point, b: Point): boolean {
  return a.pos === b.pos && a.root === b.root;
}

export function keyOfElement(
  reader: Reader,
  node: NodeJSON | null | undefined,
  root?: string
): NodeKey | null {
  if (!node || !isElementNode(node)) return null;
  if (typeof node.id === 'string') {
    const byNodeId = byId(reader, node.id, root);
    if (byNodeId) return byNodeId;
  }
  const { doc } = stateOf(reader);
  const size = doc.size(root);
  if (size <= 0) return null;
  for (const [key, , candidate] of doc.nodes(span(0, size, root))) {
    if (candidate === node) return key;
  }
  return null;
}

export function caretPointForKey(
  reader: Reader,
  key: NodeKey,
  end = false
): Point | null {
  const state = stateOf(reader);
  const block = elementOf(reader, key);
  if (!block) return null;
  if (isTextblock(state, block.node.type)) {
    return point(end ? block.end : block.start, block.root);
  }
  const inner = blocksIn(reader, span(block.start, block.end, block.root));
  const target = end ? inner.at(-1) : inner[0];
  return target ? point(end ? target.end : target.start, target.root) : null;
}

export function caretPointForRoot(
  reader: Reader,
  end = false,
  root?: string
): Point | null {
  const blocks = allBlocks(reader, root);
  const target = end ? blocks.at(-1) : blocks[0];
  return target ? point(end ? target.end : target.start, target.root) : null;
}

export function getTableRowKeys(reader: Reader, tableKey: NodeKey): NodeKey[] {
  const tableBlock = elementOf(reader, tableKey);
  if (!tableBlock || tableBlock.node.type !== 'table') return [];
  const { doc } = stateOf(reader);
  const keys: NodeKey[] = [];
  let skipUntil = -1;
  for (const [key, at, node] of doc.nodes(
    span(tableBlock.start, tableBlock.end, tableBlock.root)
  )) {
    if (at.pos < skipUntil) continue;
    if (
      isElementNode(node) &&
      (node.type === 'tableRow' || node.type === 'tr')
    ) {
      keys.push(key);
      const rowBlock = elementOf(reader, key);
      if (rowBlock) skipUntil = rowBlock.end + 1;
    }
  }
  return keys;
}

export function getGridRowSlots(
  reader: Reader,
  tableKey: NodeKey,
  rowIndex: number
): TableCellSlot[] {
  const grid = openTableGrid(reader, tableKey);
  if (!grid || rowIndex < 0 || rowIndex >= grid.rows) return [];
  return collectGridCellsInRect(grid, rowIndex, rowIndex, 0, grid.columns - 1);
}

export function getGridColumnSlots(
  reader: Reader,
  tableKey: NodeKey,
  colIndex: number
): TableCellSlot[] {
  const grid = openTableGrid(reader, tableKey);
  if (!grid || colIndex < 0 || colIndex >= grid.columns) return [];
  return collectGridCellsInRect(grid, 0, grid.rows - 1, colIndex, colIndex);
}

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

const SHARED_RESIZE_OBSERVERS = new WeakMap<
  Window,
  Readonly<{
    listeners: WeakMap<Element, Set<() => void>>;
    observer: ResizeObserver;
  }>
>();

export function observeTableElementResize(
  targets: ReadonlyArray<Element | null | undefined>,
  listener: () => void
): () => void {
  const valid = targets.filter((el): el is Element => el != null);
  if (!valid.length) return NOOP_UNSUB;
  const win = valid[0].ownerDocument.defaultView;
  const ObserverCtor =
    win?.ResizeObserver ??
    (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
  if (!win || !ObserverCtor) return NOOP_UNSUB;
  let shared = SHARED_RESIZE_OBSERVERS.get(win);
  if (!shared) {
    const listeners = new WeakMap<Element, Set<() => void>>();
    const observer = new ObserverCtor((entries) => {
      const fired = new Set<() => void>();
      for (const entry of entries) {
        for (const fn of listeners.get(entry.target) ?? []) fired.add(fn);
      }
      for (const fn of fired) fn();
    });
    shared = { listeners, observer };
    SHARED_RESIZE_OBSERVERS.set(win, shared);
  }
  const { listeners, observer } = shared;
  for (const el of valid) {
    let set = listeners.get(el);
    if (!set) {
      set = new Set();
      listeners.set(el, set);
      observer.observe(el);
    }
    set.add(listener);
  }
  return () => {
    for (const el of valid) {
      const set = listeners.get(el);
      if (!set) continue;
      set.delete(listener);
      if (set.size === 0) {
        listeners.delete(el);
        observer.unobserve(el);
      }
    }
  };
}

export function observeTableDomMutations(
  root: HTMLElement,
  listener: (records: MutationRecord[]) => void,
  options?: MutationObserverInit
): () => void {
  if (typeof MutationObserver === 'undefined') return NOOP_UNSUB;
  const observer = new MutationObserver((records) => listener(records));
  observer.observe(root, {
    attributes: Boolean(options?.attributeFilter),
    childList: true,
    subtree: true,
    ...options,
  });
  return () => observer.disconnect();
}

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

export function preserveTableEditorFocus(editor: Editor, root?: string): void {
  const choice = root ? { root } : undefined;
  const mounted = mountedOf(editor, choice);
  if (mounted) {
    const doc = mounted.host.ownerDocument;
    if (!mounted.host.contains(doc.activeElement)) {
      focusEditor(editor, choice);
    }
    mounted.view.flush();
    return;
  }
  focusEditor(editor, choice);
}

export const escapeTableAttrValue = (value: string): string =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

export function resolveTableDomNode(
  editor: Editor,
  editable: HTMLElement | null,
  nodeKey: TableNodeKey,
  node?: NodeJSON | null
): HTMLElement | null {
  const key =
    (node ? keyOfElement(editor, node) : null) ?? (nodeKey as NodeKey);
  const resolved = resolveDOMNode(editor, key);
  if (
    resolved instanceof HTMLElement &&
    resolved.isConnected &&
    resolved.getAttribute('data-editor-node-key') === String(key) &&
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

const DEFAULT_AUTHORED_VIEW = {
  authoredPreview: false,
  previewMode: null as string | null,
  suggesting: false,
} as const;

export function readAuthoredViewState(editor: Editor | null | undefined) {
  if (!editor) return DEFAULT_AUTHORED_VIEW;
  try {
    const viewRaw = getPluginViewStore(editor, 'authored')?.get() as
      | Readonly<{ readonly intent?: unknown; readonly preview?: unknown }>
      | undefined;
    const storeRaw = getPluginStore(editor, 'authored')?.get() as
      | Readonly<{ readonly intent?: unknown; readonly preview?: unknown }>
      | undefined;
    const av = viewRaw ?? storeRaw;
    if (!av) return DEFAULT_AUTHORED_VIEW;
    const previewMode =
      typeof av.preview === 'string' && av.preview.length > 0
        ? av.preview
        : null;
    const intent = previewMode === null ? av.intent : undefined;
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

export function resolveTableByKeyOrElement(
  reader: Reader,
  targetKey?: TableNodeKey | null,
  targetElement?: TableElement | null
): Readonly<{
  element: TableElement;
  key: NodeKey;
  root?: string;
}> | null {
  if (targetKey !== undefined && targetKey !== null) {
    const direct = elementOf(reader, targetKey as NodeKey);
    if (direct && direct.node.type === 'table') {
      return {
        element: direct.node as TableElement,
        key: direct.key,
        ...(direct.root ? { root: direct.root } : {}),
      };
    }
    const byNodeId = byId(reader, String(targetKey));
    if (byNodeId) {
      const found = elementOf(reader, byNodeId);
      if (found && found.node.type === 'table') {
        return {
          element: found.node as TableElement,
          key: found.key,
          ...(found.root ? { root: found.root } : {}),
        };
      }
    }
  }
  const keyStr =
    targetKey !== undefined && targetKey !== null ? String(targetKey) : null;
  const { doc } = stateOf(reader);
  const size = doc.size();
  if (size <= 0) return null;
  for (const [key, at, node] of doc.nodes(span(0, size))) {
    if (!isElementNode(node) || node.type !== 'table') continue;
    if (
      (targetElement && node === targetElement) ||
      (keyStr !== null &&
        (String(key) === keyStr ||
          (typeof node.id === 'string' && node.id === keyStr)))
    ) {
      return {
        element: node as TableElement,
        key,
        ...(at.root ? { root: at.root } : {}),
      };
    }
  }
  return null;
}

export function resolveTableLocation(
  editor: Editor,
  tableNodeKey?: TableNodeKey | null,
  elementHint?: TableElement | null
): ResolvedTableLocation | null {
  const fromSelection = resolveTableBlock(editor);
  const keyStr =
    tableNodeKey !== undefined && tableNodeKey !== null
      ? String(tableNodeKey)
      : null;

  let resolved: Readonly<{
    element: TableElement;
    key: NodeKey;
    root?: string;
  }> | null = null;
  let cellKey: NodeKey | null = null;
  let cellElement: TableCellElement | null = null;
  let rowIndex = 0;
  let colIndex = 0;

  if (
    fromSelection &&
    (keyStr === null ||
      String(fromSelection.key) === keyStr ||
      (typeof fromSelection.node.id === 'string' &&
        fromSelection.node.id === keyStr))
  ) {
    resolved = {
      element: fromSelection.node,
      key: fromSelection.key,
      ...(fromSelection.root ? { root: fromSelection.root } : {}),
    };
    const cellBlock = resolveCellBlock(editor);
    if (cellBlock) {
      const grid = openTableGrid(editor, fromSelection.key);
      const slot = grid ? findCellSlotInGrid(grid, cellBlock.key) : null;
      if (slot) {
        rowIndex = slot.row;
        colIndex = slot.col;
        cellKey = cellBlock.key;
        cellElement = cellBlock.node;
      }
    }
  }

  if (!resolved && (tableNodeKey !== undefined || elementHint)) {
    resolved = resolveTableByKeyOrElement(editor, tableNodeKey, elementHint);
  }
  if (!resolved) return null;

  if (!cellKey) {
    const grid = openTableGrid(editor, resolved.key);
    const first = grid?.cell(rowIndex, colIndex);
    if (first) {
      const cb = elementOf(editor, first.key);
      cellKey = first.key;
      cellElement =
        cb && isElementNode(cb.node) ? (cb.node as TableCellElement) : null;
    }
  }

  return {
    cellElement,
    cellKey,
    colIndex,
    element: resolved.element,
    ...(resolved.root ? { root: resolved.root } : {}),
    rowIndex,
    tableKey: resolved.key,
  };
}

const NOOP_UNSUB = () => {};

export function useTableCommitVersion(
  editor: Editor | null,
  kinds: ReadonlyArray<'document' | 'selection'>
): number {
  const versionRef = useRef(0);
  const kindsRef = useRef(kinds);
  useIsomorphicLayoutEffect(() => {
    kindsRef.current = kinds;
  }, [kinds]);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      editor
        ? editor.subscribe((receipt) => {
            const watchDoc = kindsRef.current.includes('document');
            const watchSel = kindsRef.current.includes('selection');
            const docChanged = hasEdits(receipt);
            const selChanged =
              receipt.before.selection !== receipt.after.selection;
            if ((watchDoc && docChanged) || (watchSel && selChanged)) {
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
