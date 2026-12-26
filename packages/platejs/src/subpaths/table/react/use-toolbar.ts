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
  hasPlugin,
  isElementNode,
  type NodeKey,
  nodesGet,
} from '../../../core';
import {
  tableCanSplit,
  tableLockState,
  tableSerialize,
  UNLOCKED_TABLE_LOCK_STATE,
} from '../../../features/table';
import { isTableGridLocked } from '../../../features/table/presentation.internal';
import {
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../../react/primitives';
import {
  findTableHostFromEl,
  getEditorEditable,
  getLogicalFirstRowColumnCount,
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

const MENU_SELECTOR =
  '[role="menu"], [role="listbox"], [data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]';
const CHROME_SELECTOR =
  '[data-table-row-handle-slot="true"], [data-table-column-handle="true"], [data-table-overlay="true"], [data-table-extend-bar]';
const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift']);

type ActiveTableToolbar = {
  barRef: React.RefObject<HTMLDivElement | null>;
  handleMenuOpen: boolean;
  ownedOverlayOpen: boolean;
  tableNodeKey: TableNodeKey;
};
type DismissalStore = {
  activeToolbars: Set<ActiveTableToolbar>;
  detach: (() => void) | null;
  dismissedTableKey: TableNodeKey | null;
  listeners: Set<() => void>;
  pendingKeyboardEntry: boolean;
};

const DISMISSALS = new WeakMap<Editor, DismissalStore>();
const getDismissalStore = (editor: Editor): DismissalStore => {
  let store = DISMISSALS.get(editor);
  if (!store) {
    store = {
      activeToolbars: new Set(),
      detach: null,
      dismissedTableKey: null,
      listeners: new Set(),
      pendingKeyboardEntry: false,
    };
    DISMISSALS.set(editor, store);
  }
  return store;
};

const isInsideTableTarget = (
  editor: Editor,
  tableNodeKey: TableNodeKey,
  target: Element
): boolean => {
  const entry = nodesGet(editor, tableNodeKey as NodeKey);
  const tableNode =
    entry && isElementNode(entry[0]) && entry[0].type === 'table'
      ? entry[0]
      : null;
  if (!tableNode) return false;
  const hostEl = resolveTableDomNode(
    editor,
    getEditorEditable(editor),
    tableNodeKey,
    tableNode
  );
  if (!hostEl?.contains(target)) return false;
  const tableEl =
    hostEl.tagName === 'TABLE' ? hostEl : hostEl.querySelector('table');
  return Boolean(tableEl?.contains(target) || target.closest(CHROME_SELECTOR));
};

const resolveInsideTableKey = (
  editor: Editor,
  target: Element
): TableNodeKey | null => {
  const editable = getEditorEditable(editor);
  if (!editable?.contains(target)) return null;
  const host = findTableHostFromEl(target);
  if (
    host &&
    editable.contains(host.wrapperEl) &&
    isInsideTableTarget(editor, host.rawKey, target)
  ) {
    return host.rawKey;
  }
  for (
    let cur: Element | null = target;
    cur && editable.contains(cur);
    cur = cur.parentElement
  ) {
    const key = cur.getAttribute('data-editor-node-key');
    if (!key) continue;
    const entry = nodesGet(editor, key);
    if (entry && isElementNode(entry[0]) && entry[0].type === 'table') {
      return isInsideTableTarget(editor, key, target) ? key : null;
    }
  }
  return null;
};

const getSelectionTableKey = (editor: Editor): TableNodeKey | null =>
  resolveTableLocation(editor)?.tableKey ?? null;

export const setDismissedTableToolbar = (
  editor: Editor,
  tableNodeKey: TableNodeKey | null
) => {
  const store = getDismissalStore(editor);
  if (tableNodeKey !== null) store.pendingKeyboardEntry = false;
  if (store.dismissedTableKey === tableNodeKey) {
    syncDismissalListeners(editor, store);
    return;
  }
  store.dismissedTableKey = tableNodeKey;
  syncDismissalListeners(editor, store);
  for (const fn of store.listeners) fn();
};

function syncDismissalListeners(editor: Editor, store: DismissalStore) {
  if (
    !store.listeners.size &&
    !store.activeToolbars.size &&
    store.dismissedTableKey === null
  ) {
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
  const doc =
    activeBarDoc ??
    getEditorEditable(editor)?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  if (!doc) return;
  const win = doc.defaultView;
  const target = win ?? doc;

  const onPointerDown = (event: Event) => {
    const pe = event as PointerEvent;
    if (pe.button !== 0 || pe.ctrlKey) return;
    const editable = getEditorEditable(editor);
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
          Boolean(targetEl?.closest(MENU_SELECTOR)))
      ) {
        return;
      }
    }
    store.pendingKeyboardEntry = false;
    if (targetEl && resolveInsideTableKey(editor, targetEl)) {
      setDismissedTableToolbar(editor, null);
      return;
    }
    const activeKey =
      store.dismissedTableKey ??
      getSelectionTableKey(editor) ??
      store.activeToolbars.values().next().value?.tableNodeKey ??
      null;
    if (activeKey) setDismissedTableToolbar(editor, activeKey);
  };

  const onKeyDown = (event: Event) => {
    const ke = event as KeyboardEvent;
    if (store.dismissedTableKey === null) return;
    const editable = getEditorEditable(editor);
    if (editable && !editable.isConnected) {
      setDismissedTableToolbar(editor, null);
      return;
    }
    if (ke.isComposing || ke.key === 'Escape' || MODIFIER_KEYS.has(ke.key)) {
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
      entry && isElementNode(entry[0]) && entry[0].type === 'table';
    const rawTags = commit.meta?.tags;
    const isReplace =
      commit.meta?.origin === 'value:replace' ||
      rawTags === 'replace' ||
      rawTags === 'value:replace' ||
      (Array.isArray(rawTags) &&
        (rawTags.includes('replace') || rawTags.includes('value:replace')));
    const selKey = getSelectionTableKey(editor);
    const isDomSel =
      commit.meta?.origin === 'dom:selection' ||
      commit.meta?.origin === 'dom:padding-click';
    const programmaticEntry =
      Boolean(commit.selectionChanged) &&
      !isDomSel &&
      selKey !== null &&
      (selKey !== key || !commit.docChanged);
    if (
      commit.sessionSwapped ||
      isReplace ||
      !liveTable ||
      (store.pendingKeyboardEntry && selKey === key) ||
      programmaticEntry
    ) {
      store.pendingKeyboardEntry = false;
      setDismissedTableToolbar(editor, null);
    }
  });

  target.addEventListener('pointerdown', onPointerDown, true);
  target.addEventListener('keydown', onKeyDown, true);
  store.detach = () => {
    target.removeEventListener('pointerdown', onPointerDown, true);
    target.removeEventListener('keydown', onKeyDown, true);
    stopCommit();
  };
}

/** Manages temporary dismissal of the floating toolbar for a specific table. */
export function useTableToolbarDismissal(
  tableNodeKey: TableNodeKey
): TableToolbarDismissalState {
  const editor = useOptionalEditor();
  const [fallbackKey, setFallbackKey] = useState<TableNodeKey | null>(null);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return () => {};
      const store = getDismissalStore(editor);
      store.listeners.add(onStoreChange);
      syncDismissalListeners(editor, store);
      return () => {
        store.listeners.delete(onStoreChange);
        syncDismissalListeners(editor, store);
      };
    },
    [editor]
  );
  const storeDismissed = useSyncExternalStore(
    subscribe,
    () =>
      editor
        ? getDismissalStore(editor).dismissedTableKey === tableNodeKey
        : false,
    () => false
  );
  const dismiss = useCallback(() => {
    if (editor) setDismissedTableToolbar(editor, tableNodeKey);
    else setFallbackKey(tableNodeKey);
  }, [editor, tableNodeKey]);
  const isInsideTarget = useCallback(
    (target: Element) =>
      editor
        ? isInsideTableTarget(editor, tableNodeKey, target)
        : target.closest(
            `[data-table-key="${String(tableNodeKey)}"], table`
          ) !== null,
    [editor, tableNodeKey]
  );
  return {
    dismiss,
    dismissed: editor ? storeDismissed : fallbackKey === tableNodeKey,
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
    const store = getDismissalStore(editor);
    const entry: ActiveTableToolbar = {
      barRef,
      handleMenuOpen,
      ownedOverlayOpen,
      tableNodeKey,
    };
    store.activeToolbars.add(entry);
    syncDismissalListeners(editor, store);
    return () => {
      store.activeToolbars.delete(entry);
      syncDismissalListeners(editor, store);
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
    showContent: isOpen && (singleCell || ready === pending),
    singleCell,
  };
}

const readDocRtl = () =>
  typeof document !== 'undefined' &&
  (document.documentElement.dir || document.body?.dir || '').toLowerCase() ===
    'rtl';

/** Computes enabled commands, alignment, and formatting state for a table toolbar. */
export function useTableToolbarState(
  options: TableToolbarStateOptions = {}
): TableToolbarState {
  const editor = useOptionalEditor();
  const readOnly = useEditorReadOnly();
  const [copied, setCopied] = useState<'csv' | 'markdown' | null>(null);
  const [rtl, setRtl] = useState(readDocRtl);
  const { tableNodeKey } = options;
  const version = useTableCommitVersion(editor, [
    'selection',
    'structure',
    'properties',
    'replace',
  ]);
  const location = useMemo(() => {
    void version;
    return editor ? resolveTableLocation(editor, tableNodeKey) : null;
  }, [editor, tableNodeKey, version]);
  const refreshRtl = useCallback(() => setRtl(readDocRtl()), []);

  const element = location?.element ?? null;
  const isFloatingMode = options.singleCell !== undefined;
  const {
    authoredPreview,
    canSubdivideSelection,
    canUnmergeSelection,
    gridLocked: tableGridLocked,
    lockState,
  } = useEditorSelector(
    (ed) => {
      const liveTable = resolveTableLocation(ed, tableNodeKey)?.element ?? null;
      const hasTable = hasPlugin(ed, 'table');
      return {
        authoredPreview: readAuthoredViewState(ed).authoredPreview,
        canSubdivideSelection:
          hasTable && options.singleCell !== false
            ? tableCanSplit(ed, { columns: 2 })
            : false,
        canUnmergeSelection: hasTable ? tableCanSplit(ed) : false,
        gridLocked: isTableGridLocked(liveTable),
        lockState: hasTable
          ? tableLockState(
              ed,
              isFloatingMode && liveTable ? { at: liveTable } : undefined
            )
          : UNLOCKED_TABLE_LOCK_STATE,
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

  const rowCount = element?.children.length ?? 0;
  const colCount = element ? getLogicalFirstRowColumnCount(element) : 0;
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
  const canSplitRows =
    splitGate && canSubdivideSelection && !lockState.splitCellRowsLocked;
  const canSplitColumns =
    splitGate && canSubdivideSelection && !lockState.splitCellColumnsLocked;

  const copy = useCallback(
    (format: 'csv' | 'markdown') => {
      if (editor && element) {
        const serialized = tableSerialize(editor, {
          at: element,
          format,
        })?.replaceAll('\r\n', '\n');
        if (serialized && typeof navigator !== 'undefined') {
          void navigator.clipboard?.writeText?.(serialized);
        }
      }
      setCopied(format);
    },
    [editor, element]
  );

  const runSingleCellAction = useCallback(
    (action: () => void) => {
      if (
        !isDisabled &&
        tableSelected &&
        editor &&
        (readActiveTableSelection(editor)?.cells.length ?? 0) === 1
      ) {
        action();
      }
    },
    [editor, isDisabled, tableSelected]
  );

  return {
    authoredPreview,
    canAlignCell: canMutateTable && !lockState.cellFormatLocked,
    canDeleteCol: axisGate && colCount > 1 && !lockState.columnDeleteLocked,
    canDeleteRow: axisGate && rowCount > 1 && !lockState.rowDeleteLocked,
    canDeleteTable: axisGate && !lockState.tableContainsLocked,
    canFormatCell:
      !effectiveGridLocked && !isDisabled && !lockState.cellFormatLocked,
    canInsertColAfter: axisGate && !lockState.columnInsertAfterLocked,
    canInsertColBefore: axisGate && !lockState.columnInsertBeforeLocked,
    canInsertRowAfter: axisGate && !lockState.rowInsertAfterLocked,
    canInsertRowBefore: axisGate && !lockState.rowInsertBeforeLocked,
    canMerge: mergeGate && !lockState.selectionContentLocked,
    canMutateTable,
    canSort: canMutateTable && rowCount > 1 && !lockState.sortLocked,
    canSplitCell: canSplitRows || canSplitColumns,
    canSplitColumns,
    canSplitRows,
    canStyleTable: canMutateTable && !lockState.tableLocked,
    canUnmerge: axisGate && canUnmergeSelection && !lockState.unmergeLocked,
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
