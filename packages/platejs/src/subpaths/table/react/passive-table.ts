import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  childrenGet,
  type Editor,
  getEditorRootElement,
  hasPlugin,
  isElementNode,
  type NodeKey,
  nodeKey,
  resolveDOMNode,
} from '../../../core';
import {
  resolveTableConfig,
  type TableElement,
  tableColumnWidths,
} from '../../../features/table';
import { useEditorSelector } from '../../../react/primitives';
import {
  escapeTableAttrValue,
  findTableHostFromEl,
  findTablePathByKeyOrElement,
  getEditorEditable,
  resolveDisplayTableColumnWidths,
} from './dom-utils';
import type { TableOverlayDomTarget } from './types';

type PassiveTableRegistry = {
  anyDomListeners: Set<() => void>;
  domListeners: Map<string, Set<() => void>>;
  elements: Set<{
    readonly element: TableElement;
    readonly tableEl: HTMLTableElement;
  }>;
  pendingRemount: boolean;
  remountListeners: Set<(force: boolean) => void>;
};

const REGISTRIES = new WeakMap<Editor, PassiveTableRegistry>();
const getRegistry = (editor: Editor): PassiveTableRegistry | undefined =>
  REGISTRIES.get(editor);

const ensureRegistry = (editor: Editor): PassiveTableRegistry => {
  let reg = REGISTRIES.get(editor);
  if (!reg) {
    reg = {
      anyDomListeners: new Set(),
      domListeners: new Map(),
      elements: new Set(),
      pendingRemount: false,
      remountListeners: new Set(),
    };
    REGISTRIES.set(editor, reg);
  }
  return reg;
};

export const subscribePassiveTableRemount = (
  editor: Editor,
  listener: (force: boolean) => void
) => {
  const { remountListeners } = ensureRegistry(editor);
  remountListeners.add(listener);
  return () => remountListeners.delete(listener);
};

export const subscribeAnyPassiveTableDomMount = (
  editor: Editor,
  listener: () => void
) => {
  const { anyDomListeners } = ensureRegistry(editor);
  anyDomListeners.add(listener);
  return () => anyDomListeners.delete(listener);
};

function subscribePassiveTableDomMount(
  editor: Editor,
  tableNodeKey: NodeKey,
  listener: () => void
) {
  const keyStr = String(tableNodeKey);
  const { domListeners } = ensureRegistry(editor);
  let set = domListeners.get(keyStr);
  if (!set) domListeners.set(keyStr, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) domListeners.delete(keyStr);
  };
}

function notifyPassiveTableDomMount(editor: Editor, tableNodeKey: NodeKey) {
  const reg = getRegistry(editor);
  if (!reg) return;
  for (const fn of reg.domListeners.get(String(tableNodeKey)) ?? []) fn();
  for (const fn of reg.anyDomListeners) fn();
}

export function notifyAllPassiveTableDomMounts(editor: Editor) {
  const reg = getRegistry(editor);
  if (!reg) return;
  for (const set of reg.domListeners.values()) for (const fn of set) fn();
  for (const fn of reg.anyDomListeners) fn();
}

export function syncPassiveTableColumnWidths(
  tableEl: HTMLTableElement,
  wrapperEl: HTMLDivElement,
  element: TableElement,
  resolvedWidths: readonly number[],
  defaultTableWidth: number | null,
  previewWidths?: ReadonlyMap<number, number>,
  editor?: Editor | null
): void {
  const rawWidths = resolveDisplayTableColumnWidths(element, editor);
  const colCount = resolvedWidths.length;
  const explicitWidths = resolvedWidths.map((rw, i) => {
    const pv = previewWidths?.get(i);
    if (typeof pv === 'number' && pv > 0) return pv;
    if (defaultTableWidth !== null) return rw;
    return typeof rawWidths?.[i] === 'number' && rawWidths[i] > 0
      ? rawWidths[i]
      : null;
  });
  const existing = tableEl.querySelector<HTMLTableColElement>(
    ':scope > colgroup[data-table-passive-colgroup="true"]'
  );
  if (!explicitWidths.some((w) => w !== null)) {
    existing?.remove();
    tableEl.style.width = '';
    tableEl.style.minWidth = '';
    wrapperEl.removeAttribute('data-table-fit-width');
    return;
  }

  let colgroup: HTMLElement | null = existing;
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
  for (let i = 0; i < colCount; i += 1) {
    const col = colgroup.children[i] as HTMLElement | undefined;
    const width = explicitWidths[i] ?? null;
    if (!col) continue;
    if (width !== null) {
      totalWidth += width;
      const px = `${width}px`;
      col.style.width = px;
      col.style.minWidth = px;
      col.style.maxWidth = px;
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

export function syncPassiveTableWidthsIfNeeded(
  editor: Editor,
  tableEl: HTMLTableElement,
  wrapperEl: HTMLDivElement,
  element: TableElement,
  defaultTableWidth: number | null,
  displayWidths = resolveDisplayTableColumnWidths(element, editor)
): void {
  const hasStored = Boolean(
    displayWidths?.some((w) => typeof w === 'number' && w > 0)
  );
  if (
    !hasStored &&
    defaultTableWidth === null &&
    !element.layout &&
    !tableEl.querySelector(
      ':scope > colgroup[data-table-passive-colgroup="true"]'
    )
  ) {
    return;
  }
  const resolvedWidths = displayWidths?.length
    ? displayWidths
    : hasPlugin(editor, 'table')
      ? tableColumnWidths(editor, element)
      : [];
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

const syncPassiveTableDom = (
  tableEl: HTMLTableElement,
  element?: TableElement,
  editor?: Editor | null
) => {
  const widths = resolveDisplayTableColumnWidths(element, editor);
  if (widths?.length) tableEl.dataset.tableColCount = String(widths.length);
};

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
    if (htmlEl) htmlEl.dataset.tablePassiveBound = 'true';
    return () => {
      if (htmlEl) delete htmlEl.dataset.tablePassiveBound;
    };
  }
  const editor = editorOrEl as Editor | null;
  if (!editor || !tableEl) return;
  const { elements } = ensureRegistry(editor);
  for (const entry of elements) {
    if (entry.tableEl === tableEl) elements.delete(entry);
  }
  elements.add({ element, tableEl });
  syncPassiveTableDom(tableEl, element, editor);

  const wrapperEl = tableEl.parentElement;
  if (!(wrapperEl instanceof HTMLDivElement)) return;
  const host = findTableHostFromEl(wrapperEl);
  const tableNodeKey = nodeKey(editor, element) ?? host?.rawKey ?? null;
  if (tableNodeKey) {
    if (host?.hostEl && resolveDOMNode(editor, element) === host.hostEl) {
      notifyPassiveTableDomMount(editor, tableNodeKey);
    } else {
      queueMicrotask(() => notifyPassiveTableDomMount(editor, tableNodeKey));
    }
  }
  try {
    if (!hasPlugin(editor, 'table')) return;
    const rawDefault = resolveTableConfig(editor).defaultTableWidth;
    syncPassiveTableWidthsIfNeeded(
      editor,
      tableEl,
      wrapperEl,
      element,
      typeof rawDefault === 'number' ? rawDefault : null
    );
  } catch {
    // TablePlugin may not be registered on the editor yet.
  }
}

/** Schedules a passive DOM synchronization pass for a table element or editor. */
export function schedulePassiveTableSync(
  target: Editor | HTMLElement | null
): void {
  if (!target || typeof HTMLElement === 'undefined') return;
  if (target instanceof HTMLElement) {
    if (target instanceof HTMLTableElement) syncPassiveTableDom(target);
    return;
  }
  const reg = getRegistry(target);
  if (!reg || reg.pendingRemount) return;
  reg.pendingRemount = true;
  queueMicrotask(() => {
    reg.pendingRemount = false;
    for (const entry of reg.elements) {
      syncPassiveTableDom(entry.tableEl, entry.element, target);
    }
    for (const fn of reg.remountListeners) fn(false);
    notifyAllPassiveTableDomMounts(target);
  });
}

const containsTableElement = (nodes: readonly unknown[]): boolean =>
  nodes.some(
    (n) =>
      isElementNode(n) &&
      (n.type === 'table' || containsTableElement(n.children))
  );

/** Returns whether the current document contains at least one table block. */
export const useHasTables = (): boolean =>
  useEditorSelector((ed) => containsTableElement(childrenGet(ed)), {
    dependsOn: ['structure', 'replace'],
  });

function resolvePassiveTableDom(
  editor: Editor,
  tableNodeKey: NodeKey,
  rootHint: HTMLElement | null
) {
  if (typeof HTMLElement === 'undefined') return null;
  const entry = findTablePathByKeyOrElement(editor, tableNodeKey);
  const tableNode = entry?.[0] ?? null;
  const tablePath = entry?.[1] ?? null;
  const extract = (candidate: HTMLElement | null | undefined) => {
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
    return wrapperEl?.isConnected && tableEl?.isConnected
      ? { tableEl, wrapperEl }
      : null;
  };
  for (const candidate of [
    tableNode ? resolveDOMNode(editor, tableNode) : null,
    resolveDOMNode(editor, tableNodeKey),
    tablePath ? resolveDOMNode(editor, tablePath) : null,
  ]) {
    const resolved = extract(candidate);
    if (resolved) return resolved;
  }
  const root =
    rootHint ?? getEditorRootElement(editor) ?? getEditorEditable(editor);
  if (root) {
    const esc = escapeTableAttrValue(String(tableNodeKey));
    const resolved =
      extract(
        root.querySelector<HTMLElement>(`[data-editor-node-key="${esc}"]`)
      ) ??
      extract(root.querySelector<HTMLElement>(`[data-widget-key="${esc}"]`));
    if (resolved) return resolved;
  }
  const targetKeyStr = String(tableNodeKey);
  for (const item of getRegistry(editor)?.elements ?? []) {
    if (!item.tableEl.isConnected) continue;
    if (
      (tableNode && item.element === tableNode) ||
      String(nodeKey(editor, item.element)) === targetKeyStr
    ) {
      const wrapperEl = item.tableEl.closest<HTMLDivElement>(
        '[data-table-wrapper="true"]'
      );
      if (wrapperEl?.isConnected) return { tableEl: item.tableEl, wrapperEl };
    }
  }
  return null;
}

const GET_NULL_OVERLAY = () => null;
const NOOP_UNSUB = () => {};

export function usePassiveTableDom(
  editor: Editor | null,
  tableNodeKey: NodeKey | null,
  rootHint: HTMLElement | null
): TableOverlayDomTarget | null {
  const snapshotRef = useRef<TableOverlayDomTarget | null>(null);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor || !tableNodeKey) return NOOP_UNSUB;
      const stopCommit = editor.subscribeCommit(({ changed }) => {
        if (changed.hasAny('structure', 'replace')) onStoreChange();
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
    if (!editor || !tableNodeKey) return (snapshotRef.current = null);
    const resolved = resolvePassiveTableDom(editor, tableNodeKey, rootHint);
    if (!resolved) return (snapshotRef.current = null);
    const prev = snapshotRef.current;
    if (
      prev?.tableNodeKey === tableNodeKey &&
      prev.tableEl === resolved.tableEl &&
      prev.wrapperEl === resolved.wrapperEl
    ) {
      return prev;
    }
    return (snapshotRef.current = {
      tableEl: resolved.tableEl,
      tableNodeKey,
      wrapperEl: resolved.wrapperEl,
    });
  };
  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL_OVERLAY);
}
