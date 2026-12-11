import * as React from 'react';

import type { NodeKey } from '../../../core';
import type { TableElement, TableLockState } from '../../../features/table';
import {
  tableLockStateEqual,
  UNLOCKED_TABLE_LOCK_STATE,
} from '../../../features/table/lib/internal/lockState';
import { getOptionalAuthoredRead } from '../../../internal/authored/optionalAuthored.internal';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from '../../core';
import { TablePlugin } from './TablePlugin';
import { isElementRtl, sameTableSummary } from './tableViewHelpers.internal';

const TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS = 150;
const TABLE_SPLIT_CELL_MAX = 10;

const TABLE_TOOLBAR_MENU_SELECTOR =
  '[role="menu"], [role="listbox"], [data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]';

const TABLE_INTERACTIVE_CHROME_SELECTOR =
  '[data-table-row-handle-slot="true"], [data-table-column-handle="true"], [data-table-overlay="true"], [data-table-extend-bar]';

const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift']);

const isInsideTableTarget = (
  editor: Editor,
  tableNodeKey: NodeKey,
  target: Element
) => {
  const tableNode = editor.read.nodes.get(tableNodeKey, {
    type: TablePlugin,
  })?.[0];
  const tableHostEl = tableNode
    ? editor.api.dom.resolveDOMNode(tableNode)
    : null;

  if (!tableHostEl?.contains(target)) return false;

  const tableEl = tableHostEl.querySelector('table');

  return (
    Boolean(tableEl?.contains(target)) ||
    Boolean(target.closest(TABLE_INTERACTIVE_CHROME_SELECTOR))
  );
};

const resolveInsideTableKey = (
  editor: Editor,
  target: Element
): NodeKey | null => {
  const editable = editor.api.dom.editable();

  if (!editable?.contains(target)) return null;

  const wrapperEl = target.closest('[data-table-wrapper="true"]');

  if (!wrapperEl || !editable.contains(wrapperEl)) return null;

  const tableKey = wrapperEl
    .closest('[data-editor-node-key]')
    ?.getAttribute('data-editor-node-key') as NodeKey | null;

  return tableKey && isInsideTableTarget(editor, tableKey, target)
    ? tableKey
    : null;
};

type ActiveTableToolbar = {
  barRef: React.RefObject<HTMLDivElement | null>;
  handleMenuOpen: boolean;
  ownedOverlayOpen: boolean;
  tableNodeKey: NodeKey;
};

type TableToolbarDismissalStore = {
  activeToolbars: Set<ActiveTableToolbar>;
  detach: (() => void) | null;
  dismissedTableKey: NodeKey | null;
  listeners: Set<() => void>;
  pendingKeyboardEntry: boolean;
};

const tableToolbarDismissals = new WeakMap<
  Editor,
  TableToolbarDismissalStore
>();

const getTableToolbarDismissalStore = (editor: Editor) => {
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

const isSelectionInTable = (editor: Editor, tableNodeKey: NodeKey) =>
  editor.plugin(TablePlugin).read.selection()?.tableKey === tableNodeKey;

const setDismissedTableToolbar = (
  editor: Editor,
  tableNodeKey: NodeKey | null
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

  const doc =
    activeBarDoc ??
    editor.api.dom.editable()?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);

  if (!doc) return;

  const win = doc.defaultView;
  const listenerTarget = win ?? doc;

  const onPointerDown = (event: Event) => {
    const pointerEvent = event as PointerEvent;

    if (pointerEvent.button !== 0 || pointerEvent.ctrlKey) return;

    const editable = editor.api.dom.editable();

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
      editor.plugin(TablePlugin).read.selection()?.tableKey ??
      store.activeToolbars.values().next().value?.tableNodeKey ??
      null;

    if (activeTableKey) {
      setDismissedTableToolbar(editor, activeTableKey);
    }
  };

  const onKeyDown = (event: Event) => {
    const keyEvent = event as KeyboardEvent;

    if (store.dismissedTableKey === null) return;

    const editable = editor.api.dom.editable();

    if (editable && !editable.isConnected) {
      setDismissedTableToolbar(editor, null);
      return;
    }

    if (
      keyEvent.isComposing ||
      keyEvent.key === 'Escape' ||
      MODIFIER_KEYS.has(keyEvent.key)
    ) {
      return;
    }

    if (!isSelectionInTable(editor, store.dismissedTableKey)) {
      store.pendingKeyboardEntry = true;
    }
  };

  const stopCommit = editor.subscribeCommit(() => {
    const key = store.dismissedTableKey;

    if (key === null) return;

    if (
      !editor.read.nodes.get(key, { type: TablePlugin }) ||
      (store.pendingKeyboardEntry && isSelectionInTable(editor, key))
    ) {
      store.pendingKeyboardEntry = false;
      setDismissedTableToolbar(editor, null);
    }
  });

  // Capture on window so dismissal runs before NodeSelectionDrag stops empty-area pointerdown on document.
  listenerTarget.addEventListener('pointerdown', onPointerDown, true);
  listenerTarget.addEventListener('keydown', onKeyDown, true);

  store.detach = () => {
    listenerTarget.removeEventListener('pointerdown', onPointerDown, true);
    listenerTarget.removeEventListener('keydown', onKeyDown, true);
    stopCommit();
  };
}

/** Dismissal state returned by {@link useTableToolbarDismissal}. */
export type TableToolbarDismissalState = Readonly<{
  dismiss: () => void;
  dismissed: boolean;
  isInsideTarget: (target: Element) => boolean;
}>;

/**
 * Subscribes to per-editor table floating toolbar dismissal state, clearing
 * dismissal when clicking inside a table or navigating into it by keyboard.
 */
export function useTableToolbarDismissal(
  tableNodeKey: NodeKey
): TableToolbarDismissalState {
  const editor = useEditor();
  const subscribeDismissed = React.useCallback(
    (onStoreChange: () => void) => {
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
  const dismissed = React.useSyncExternalStore(
    subscribeDismissed,
    () =>
      getTableToolbarDismissalStore(editor).dismissedTableKey === tableNodeKey,
    () => false
  );
  const dismiss = React.useCallback(() => {
    setDismissedTableToolbar(editor, tableNodeKey);
  }, [editor, tableNodeKey]);
  const isInsideTarget = React.useCallback(
    (target: Element) => isInsideTableTarget(editor, tableNodeKey, target),
    [editor, tableNodeKey]
  );

  return {
    dismiss,
    dismissed,
    isInsideTarget,
  };
}

/** Options for {@link useTableFloatingToolbar}. */
export type TableFloatingToolbarOptions = Readonly<{
  barRef: React.RefObject<HTMLDivElement | null>;
  handleMenuOpen?: boolean;
  hasToolbarAccess: boolean;
  ownedOverlayOpen?: boolean;
  selected: boolean;
  selectedCellCount: number;
  tableNodeKey: NodeKey;
}>;

/** Open/content timing state returned by {@link useTableFloatingToolbar}. */
export type TableFloatingToolbarResult = Readonly<{
  isOpen: boolean;
  showContent: boolean;
  singleCell: boolean;
}>;

/**
 * Coordinates active table floating toolbar registration, immediate single-cell
 * action teardown on multi-cell expansion, and the expanded-selection delay.
 */
export function useTableFloatingToolbar({
  barRef,
  handleMenuOpen = false,
  hasToolbarAccess,
  ownedOverlayOpen = false,
  selected,
  selectedCellCount,
  tableNodeKey,
}: TableFloatingToolbarOptions): TableFloatingToolbarResult {
  const editor = useEditor();
  const isSingleCellToolbarOpen =
    hasToolbarAccess && selected && selectedCellCount === 1;
  const isExpandedSelectionPending = hasToolbarAccess && selectedCellCount > 1;
  const isOpen = isSingleCellToolbarOpen || isExpandedSelectionPending;
  const [prevExpandedPending, setPrevExpandedPending] = React.useState(
    isExpandedSelectionPending
  );
  const [expandedReady, setExpandedReady] = React.useState(false);

  if (prevExpandedPending !== isExpandedSelectionPending) {
    setPrevExpandedPending(isExpandedSelectionPending);
    if (!isExpandedSelectionPending && expandedReady) {
      setExpandedReady(false);
    }
  }

  React.useEffect(() => {
    if (!isExpandedSelectionPending) return undefined;

    const timeoutId = globalThis.setTimeout(() => {
      setExpandedReady(true);
    }, TABLE_MULTI_SELECTION_TOOLBAR_DELAY_MS);

    return () => {
      globalThis.clearTimeout(timeoutId);
    };
  }, [isExpandedSelectionPending]);

  React.useEffect(() => {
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

  return {
    isOpen,
    showContent:
      isSingleCellToolbarOpen || (isExpandedSelectionPending && expandedReady),
    singleCell: isSingleCellToolbarOpen,
  };
}

/** Options for {@link useTableToolbarState}. */
export type TableToolbarStateOptions = Readonly<{
  singleCell?: boolean;
  tableNodeKey?: NodeKey;
}>;

/** Derived table toolbar capabilities, lock state, RTL flag, and clipboard copy helpers. */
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

/**
 * Shared headless controller for floating and fixed table toolbars. Consolidates
 * selection, lock-state, merge/unmerge/split, sort, RTL, single-cell expansion
 * guard, and CSV/Markdown clipboard copy state into one selector.
 */
export function useTableToolbarState(
  options: TableToolbarStateOptions = {}
): TableToolbarState {
  const { singleCell, tableNodeKey } = options;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { installed } = editor.plugin(TablePlugin);
  const isFloatingMode = tableNodeKey !== undefined;

  const snapshot = useEditorSelector(
    (innerEditor) => {
      const table = innerEditor.plugin(TablePlugin);
      const authored = getOptionalAuthoredRead(innerEditor);
      const authoredView = authored?.view() ?? null;
      const nextAuthoredPreview =
        authoredView !== null && 'preview' in authoredView;

      if (!table.installed) {
        return {
          authoredPreview: nextAuthoredPreview,
          canMergeSelection: false,
          canSortSelection: false,
          canSubdivideSelection: false,
          canUnmergeSelection: false,
          element: null as TableElement | null,
          gridLocked: false,
          lockState: UNLOCKED_TABLE_LOCK_STATE,
          tableSelected: false,
        };
      }

      const tableRead = table.read;
      const nextElement = isFloatingMode
        ? (innerEditor.read.nodes.get(tableNodeKey, {
            type: TablePlugin,
          })?.[0] ?? null)
        : (tableRead.selection()?.table[0] ?? null);
      const tableSelected = nextElement !== null;

      return {
        authoredPreview: nextAuthoredPreview,
        canMergeSelection: singleCell === true ? false : tableRead.canMerge(),
        canSortSelection: isFloatingMode ? false : tableRead.canSortColumn(),
        canSubdivideSelection:
          singleCell === false ? false : tableRead.canSplit({ columns: 2 }),
        canUnmergeSelection: tableRead.canSplit(),
        element: nextElement,
        gridLocked: Boolean(nextElement && authored?.gridLocked(nextElement)),
        lockState: tableRead.lockState(
          isFloatingMode ? { at: nextElement } : undefined
        ),
        tableSelected,
      };
    },
    {
      dependsOn: [
        'structure',
        'properties',
        'selection',
        'authored',
        'readOnly',
      ],
      equalityFn: (left, right) =>
        left.authoredPreview === right.authoredPreview &&
        left.tableSelected === right.tableSelected &&
        left.gridLocked === right.gridLocked &&
        left.canMergeSelection === right.canMergeSelection &&
        left.canUnmergeSelection === right.canUnmergeSelection &&
        left.canSubdivideSelection === right.canSubdivideSelection &&
        left.canSortSelection === right.canSortSelection &&
        tableLockStateEqual(left.lockState, right.lockState) &&
        sameTableSummary(left.element, right.element),
    }
  );

  const [rtl, setRtl] = React.useState(() => {
    if (!tableNodeKey) return false;
    const dom = editor.api.dom.resolveDOMNode(tableNodeKey);

    return dom?.closest('[dir]')?.getAttribute('dir') === 'rtl';
  });

  React.useEffect(() => {
    if (!tableNodeKey) return undefined;
    const dom = editor.api.dom.resolveDOMNode(tableNodeKey);

    if (!dom) return undefined;

    const frameId = globalThis.requestAnimationFrame(() => {
      const nextRtl = isElementRtl(dom);

      setRtl((prev) => (prev === nextRtl ? prev : nextRtl));
    });

    return () => {
      globalThis.cancelAnimationFrame(frameId);
    };
  }, [editor, tableNodeKey]);

  const refreshRtl = React.useCallback(() => {
    const targetTable =
      (tableNodeKey
        ? editor.read.nodes.get(tableNodeKey, { type: TablePlugin })?.[0]
        : editor.plugin(TablePlugin).read.selection()?.table[0]) ?? null;
    const dom = targetTable ? editor.api.dom.resolveDOMNode(targetTable) : null;

    setRtl(isElementRtl(dom));
  }, [editor, tableNodeKey]);

  const [copied, setCopied] = React.useState<'csv' | 'markdown' | null>(null);
  const copiedTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  React.useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    []
  );

  const copy = React.useCallback(
    (format: 'csv' | 'markdown') => {
      const targetElement = snapshot.element;
      const text = editor
        .plugin(TablePlugin)
        .read.serialize(
          isFloatingMode && targetElement
            ? { at: targetElement, format }
            : { format }
        );

      if (text === null || !navigator.clipboard) return;
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          setCopied(format);
          if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
          copiedTimerRef.current = setTimeout(() => {
            copiedTimerRef.current = null;
            setCopied(null);
          }, 1500);
        })
        .catch(() => {});
    },
    [editor, isFloatingMode, snapshot.element]
  );

  const runSingleCellAction = React.useCallback(
    (action: () => void) => {
      if (
        (editor.plugin(TablePlugin).read.selection()?.cells.length ?? 0) > 1
      ) {
        return;
      }
      action();
      editor.api.dom.focus();
    },
    [editor]
  );

  const {
    authoredPreview,
    canMergeSelection,
    canSortSelection,
    canSubdivideSelection,
    canUnmergeSelection,
    element,
    gridLocked,
    lockState,
    tableSelected,
  } = snapshot;
  const isDisabled = readOnly || authoredPreview;
  const canMutateTable = tableSelected && !gridLocked && !isDisabled;
  const axisGate = isFloatingMode ? true : canMutateTable;
  const splitGate = isFloatingMode ? singleCell === true : canMutateTable;
  const mergeGate = isFloatingMode ? singleCell !== true : canMutateTable;
  const unmergeGate = isFloatingMode ? true : canMutateTable;

  const canMerge =
    mergeGate && canMergeSelection && !lockState.selectionContentLocked;
  const canUnmerge =
    unmergeGate && canUnmergeSelection && !lockState.unmergeLocked;
  const canSplitRows =
    splitGate && canSubdivideSelection && !lockState.splitCellRowsLocked;
  const canSplitColumns =
    splitGate && canSubdivideSelection && !lockState.splitCellColumnsLocked;
  const canSplitCell = canSplitRows || canSplitColumns;
  const canFormatCell = !gridLocked && !lockState.cellFormatLocked;
  const canAlignCell = canMutateTable && !lockState.cellFormatLocked;
  const canStyleTable = canMutateTable && !lockState.tableLocked;
  const canInsertRowBefore = axisGate && !lockState.rowInsertBeforeLocked;
  const canInsertRowAfter = axisGate && !lockState.rowInsertAfterLocked;
  const canDeleteRow = axisGate && !lockState.rowDeleteLocked;
  const canInsertColBefore = axisGate && !lockState.columnInsertBeforeLocked;
  const canInsertColAfter = axisGate && !lockState.columnInsertAfterLocked;
  const canDeleteCol = axisGate && !lockState.columnDeleteLocked;
  const canSort = canMutateTable && canSortSelection && !lockState.sortLocked;
  const canDeleteTable = axisGate && !lockState.tableContainsLocked;

  return {
    authoredPreview,
    canAlignCell,
    canDeleteCol,
    canDeleteRow,
    canDeleteTable,
    canFormatCell,
    canInsertColAfter,
    canInsertColBefore,
    canInsertRowAfter,
    canInsertRowBefore,
    canMerge,
    canMutateTable,
    canSort,
    canSplitCell,
    canSplitColumns,
    canSplitRows,
    canStyleTable,
    canUnmerge,
    copied,
    copy,
    element,
    gridLocked,
    installed,
    isDisabled,
    lockState,
    readOnly,
    refreshRtl,
    rtl,
    runSingleCellAction,
    tableSelected,
  };
}

/** Options for {@link useTableSplitCell}. */
export type TableSplitCellOptions = Readonly<{
  columnsLocked?: boolean;
  max?: number;
  onSplit?: () => void;
  rowsLocked?: boolean;
}>;

/** Headless stepper state and split command returned by {@link useTableSplitCell}. */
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

/**
 * Headless controller for split-cell preset and custom dimension steppers.
 * Respects per-axis lock flags, read-only guards, and restores editor focus.
 */
export function useTableSplitCell({
  columnsLocked = false,
  max = TABLE_SPLIT_CELL_MAX,
  onSplit,
  rowsLocked = false,
}: TableSplitCellOptions = {}): TableSplitCellResult {
  const editor = useEditor();
  const [rows, setRows] = React.useState(columnsLocked && !rowsLocked ? 2 : 1);
  const [columns, setColumns] = React.useState(columnsLocked ? 1 : 2);
  const effectiveRows = rowsLocked ? 1 : rows;
  const effectiveColumns = columnsLocked ? 1 : columns;

  const applySplit = React.useCallback(
    (nextRows = effectiveRows, nextColumns = effectiveColumns): boolean => {
      if (editor.read.view.isReadOnly()) return false;
      if (nextRows <= 1 && nextColumns <= 1) return false;
      if (rowsLocked && nextRows > 1) return false;
      if (columnsLocked && nextColumns > 1) return false;

      const result = Boolean(
        editor.plugin(TablePlugin).update.split({
          columns: nextColumns,
          rows: nextRows,
        })
      );

      onSplit?.();
      editor.api.dom.focus();

      return result;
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
    decreaseColumns: () => setColumns((value) => Math.max(1, value - 1)),
    decreaseRows: () => setRows((value) => Math.max(1, value - 1)),
    increaseColumns: () => setColumns((value) => Math.min(max, value + 1)),
    increaseRows: () => setRows((value) => Math.min(max, value + 1)),
    max,
    rows: effectiveRows,
  };
}
