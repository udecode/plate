import type * as React from 'react';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type Editor,
  getPlainText,
  hasPlugin,
  isElementNode,
  type NodeKey,
  getEditableElement,
  nodeGet,
  nodeKey,
  nodesGet,
  selectionGet,
} from '../../../core';
import { TABLE_ROW_TYPES } from '../../../core/selected-cells';
import {
  type TableElement,
  TableMap,
  tableCanSplit,
  tableLockState,
  UNLOCKED_TABLE_LOCK_STATE,
} from '../../../features/table';
import { isTableGridLocked } from '../../../features/table/presentation.internal';
import {
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../../react/primitives';
import {
  readActiveTableSelection,
  readAuthoredViewState,
  resolveTableDomNode,
  resolveTableLocation,
  tableLockStateEqual,
  useTableCommitVersion,
} from './dom-utils';
import type {
  TableFloatingToolbarOptions,
  TableFloatingToolbarResult,
  TableNodeKey,
  TableToolbarDismissalState,
  TableToolbarState,
  TableToolbarStateOptions,
} from './types';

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

function serializeTable(
  table: TableElement,
  format: 'csv' | 'markdown'
): string {
  const rows: string[][] = [];
  for (const child of table.children) {
    if (!isElementNode(child) || !TABLE_ROW_TYPES.has(child.type)) continue;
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
  const entry = nodesGet(editor, tableNodeKey as NodeKey);
  const tableNode =
    entry && isElementNode(entry[0]) && entry[0].type === 'table'
      ? entry[0]
      : null;
  if (!tableNode) return null;
  const editable =
    (getEditableElement(editor) as HTMLElement | null | undefined) ?? null;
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
    (getEditableElement(editor) as HTMLElement | null | undefined) ?? null;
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
      const entry = nodesGet(editor, key);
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
  const sel = selectionGet(editor);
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
    const node = nodeGet(editor, prefix, root);
    if (node && isElementNode(node) && node.type === 'table') {
      return nodeKey(editor, node, root);
    }
  }
  return null;
};

export const setDismissedTableToolbar = (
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
    (getEditableElement(editor) as HTMLElement | null | undefined) ?? null;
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
      (getEditableElement(editor) as HTMLElement | null | undefined) ?? null;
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
      (getEditableElement(editor) as HTMLElement | null | undefined) ?? null;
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

    const entry = nodesGet(editor, key as NodeKey);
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
      const hasTable = hasPlugin(innerEditor, 'table');
      const nextLockState = hasTable
        ? tableLockState(
            innerEditor,
            isFloatingMode && liveTable ? { at: liveTable } : undefined
          )
        : UNLOCKED_TABLE_LOCK_STATE;
      const nextCanSubdivide =
        !hasTable || options.singleCell === false
          ? false
          : tableCanSplit(innerEditor, { columns: 2 });
      const nextCanUnmerge = hasTable ? tableCanSplit(innerEditor) : false;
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
    installed: Boolean(editor && hasPlugin(editor, 'table')),
    isDisabled,
    lockState,
    readOnly,
    refreshRtl,
    rtl,
    runSingleCellAction,
    tableSelected,
  };
}
