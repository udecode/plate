import { useCallback, useRef, useSyncExternalStore } from 'react';

import {
  type Editor,
  hasPlugin,
  isElementNode,
  type NodeKey,
  childrenGet,
  getEditableElement,
  getEditorRootElement,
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
  findTablePathByKeyOrElement,
  resolveDisplayTableColumnWidths,
} from './dom-utils';
import type { TableOverlayDomTarget } from './types';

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

export function subscribePassiveTableRemount(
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

export function subscribeAnyPassiveTableDomMount(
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

export function notifyAllPassiveTableDomMounts(editor: Editor): void {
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

export function syncPassiveTableColumnWidths(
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
    nodeKey(editor, element) ??
    ((hostEl?.getAttribute('data-editor-node-key') ??
      hostEl?.getAttribute('data-widget-key')) as NodeKey | null);

  if (tableNodeKey) {
    if (hostEl && resolveDOMNode(editor, element) === hostEl) {
      notifyPassiveTableDomMount(editor, tableNodeKey);
    } else {
      queueMicrotask(() => {
        notifyPassiveTableDomMount(editor, tableNodeKey);
      });
    }
  }

  try {
    if (!hasPlugin(editor, 'table')) return;
    const rawDefaultWidth = resolveTableConfig(editor).defaultTableWidth;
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
          : tableColumnWidths(editor, element);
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
  if (!target || typeof HTMLElement === 'undefined') return;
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
  return useEditorSelector((ed) => containsTableElement(childrenGet(ed)), {
    dependsOn: ['structure', 'replace'],
  });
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
    tableNode ? resolveDOMNode(editor, tableNode) : null,
    resolveDOMNode(editor, tableNodeKey),
    tablePath ? resolveDOMNode(editor, tablePath) : null,
  ];
  for (const candidate of candidates) {
    const resolved = extractFromHost(candidate);
    if (resolved) return resolved;
  }

  const root =
    rootHint ??
    getEditorRootElement(editor) ??
    getEditableElement(editor) ??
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
        String(nodeKey(editor, item.element)) === targetKeyStr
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
