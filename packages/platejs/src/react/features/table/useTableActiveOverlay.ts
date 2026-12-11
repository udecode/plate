import * as React from 'react';

import {
  defineIndex,
  ElementApi,
  type NodeKey,
  RangeApi,
  SelectionApi,
} from '../../../core';
import type { TableElement } from '../../../features/table';
import { getOptionalAuthoredRead } from '../../../internal/authored/optionalAuthored.internal';
import {
  type Editor,
  useEditor,
  useEditorIndex,
  useEditorSelector,
  usePluginStore,
} from '../../core';
import { TableCellPlugin, TablePlugin } from './TablePlugin';
import {
  sameTableSummary,
  syncPassiveTableColumnWidths,
} from './tableViewHelpers.internal';

/** Initial pointer snapshot replayed when passive table controls mount on hover. */
export type TableOverlayInitialPointer = Readonly<{
  buttons: number;
  clientX: number;
  clientY: number;
  pointerType: string;
  target: Element;
}>;

/** Resolved DOM and identity target for the active or hovered passive table. */
export type TableOverlayTarget = Readonly<{
  element: TableElement;
  initialHoveredRowKey: NodeKey | null;
  initialPointer: TableOverlayInitialPointer | null;
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

/** Resolved passive DOM target for a selected table detached from the hovered table. */
export type TableOverlayDomTarget = Readonly<{
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

/** Headless overlay state returned by {@link useTableActiveOverlay}. */
export type TableActiveOverlayState = Readonly<{
  active: TableOverlayTarget | null;
  authoredPreview: boolean;
  selectedCellCount: number;
  selectedTableKey: NodeKey | null;
  separateSelectedToolbar: TableOverlayDomTarget | null;
  setBusy: (busy: boolean) => void;
}>;

type PassiveTableRemountListener = (force: boolean) => void;

const PASSIVE_TABLE_REMOUNT_LISTENERS = new WeakMap<
  Editor,
  Set<PassiveTableRemountListener>
>();
const PASSIVE_TABLE_DOM_LISTENERS = new WeakMap<
  Editor,
  Map<NodeKey, Set<() => void>>
>();
const PENDING_PASSIVE_TABLE_REMOUNT = new WeakSet<Editor>();

const subscribePassiveTableRemount = (
  editor: Editor,
  listener: PassiveTableRemountListener
) => {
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
};

const subscribePassiveTableDomMount = (
  editor: Editor,
  tableNodeKey: NodeKey,
  listener: () => void
) => {
  let byKey = PASSIVE_TABLE_DOM_LISTENERS.get(editor);

  if (!byKey) {
    byKey = new Map();
    PASSIVE_TABLE_DOM_LISTENERS.set(editor, byKey);
  }
  let listeners = byKey.get(tableNodeKey);

  if (!listeners) {
    listeners = new Set();
    byKey.set(tableNodeKey, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners?.delete(listener);
    if (listeners && listeners.size === 0) {
      byKey?.delete(tableNodeKey);
      if (byKey && byKey.size === 0) {
        PASSIVE_TABLE_DOM_LISTENERS.delete(editor);
      }
    }
  };
};

const notifyPassiveTableDomMount = (editor: Editor, tableNodeKey: NodeKey) => {
  const listeners = PASSIVE_TABLE_DOM_LISTENERS.get(editor)?.get(tableNodeKey);

  if (!listeners || listeners.size === 0) return;
  for (const listener of listeners) {
    listener();
  }
};

const notifyAllPassiveTableDomMounts = (editor: Editor) => {
  const byKey = PASSIVE_TABLE_DOM_LISTENERS.get(editor);

  if (!byKey || byKey.size === 0) return;
  for (const listeners of byKey.values()) {
    for (const listener of listeners) {
      listener();
    }
  }
};

const notifyPassiveTableRemount = (editor: Editor, force = true) => {
  const listeners = PASSIVE_TABLE_REMOUNT_LISTENERS.get(editor);

  if (listeners && listeners.size > 0) {
    for (const listener of listeners) {
      listener(force);
    }
  }
  notifyAllPassiveTableDomMounts(editor);
};

/**
 * Schedules a passive table `<colgroup>` and DOM-binding refresh after a
 * `domSpec` render produces or swaps a passive table host.
 */
export function schedulePassiveTableSync(editor: Editor): void {
  if (
    PENDING_PASSIVE_TABLE_REMOUNT.has(editor) ||
    (!PASSIVE_TABLE_REMOUNT_LISTENERS.has(editor) &&
      !PASSIVE_TABLE_DOM_LISTENERS.has(editor))
  ) {
    return;
  }
  PENDING_PASSIVE_TABLE_REMOUNT.add(editor);
  queueMicrotask(() => {
    PENDING_PASSIVE_TABLE_REMOUNT.delete(editor);
    notifyPassiveTableRemount(editor, false);
  });
}

/**
 * Registers a React-mounted passive `<table>` host with the active table
 * overlay and synchronizes its `<colgroup>` column widths when needed.
 */
export function bindPassiveTableElement(
  editor: Editor,
  element: TableElement,
  tableEl: HTMLTableElement | null
): void {
  if (!tableEl) return;
  const wrapperEl = tableEl.parentElement;

  if (!(wrapperEl instanceof HTMLDivElement)) return;
  const hostEl = wrapperEl.closest<HTMLElement>('[data-editor-node-key]');
  const tableNodeKey =
    (hostEl?.getAttribute('data-editor-node-key') as NodeKey | null) ??
    editor.key(element);

  if (tableNodeKey) {
    if (editor.api.dom.resolveDOMNode(element) === hostEl) {
      notifyPassiveTableDomMount(editor, tableNodeKey);
    } else {
      queueMicrotask(() => {
        notifyPassiveTableDomMount(editor, tableNodeKey);
      });
    }
  }

  const tablePlugin = editor.plugin(TablePlugin);
  const { defaultTableWidth } = tablePlugin.store.get();
  const hasStoredWidths = Boolean(
    element.columnWidths?.some(
      (width) => typeof width === 'number' && width > 0
    )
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
    return;
  }

  syncPassiveTableColumnWidths(
    tableEl,
    wrapperEl,
    element,
    tablePlugin.api.columnWidths(element),
    defaultTableWidth
  );
}

const resolvePassiveTableDom = (
  editor: Editor,
  tableNodeKey: NodeKey
): {
  tableEl: HTMLTableElement;
  wrapperEl: HTMLDivElement;
} | null => {
  const tableNode = editor.read.nodes.get(tableNodeKey, {
    type: TablePlugin,
  })?.[0];

  if (!tableNode) return null;
  const hostEl = editor.api.dom.resolveDOMNode(tableNode);

  if (!(hostEl instanceof HTMLElement) || !hostEl.isConnected) return null;
  const wrapperEl = hostEl.querySelector<HTMLDivElement>(
    '[data-table-wrapper="true"]'
  );
  const tableEl = wrapperEl?.querySelector<HTMLTableElement>(
    ':scope > table[data-table-passive="true"]'
  );

  if (!wrapperEl || !tableEl) return null;

  return { tableEl, wrapperEl };
};

const usePassiveTableDom = (
  editor: Editor,
  tableNodeKey: NodeKey | null
): TableOverlayDomTarget | null => {
  const snapshotRef = React.useRef<TableOverlayDomTarget | null>(null);

  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      if (!tableNodeKey) return () => {};
      const syncAndCheck = () => {
        onStoreChange();
      };
      const stopCommit = editor.subscribeCommit(({ changed }) => {
        if (!changed.has('structure')) return;
        syncAndCheck();
      });
      const stopRemount = subscribePassiveTableDomMount(
        editor,
        tableNodeKey,
        syncAndCheck
      );

      return () => {
        stopCommit();
        stopRemount();
      };
    },
    [editor, tableNodeKey]
  );

  const getSnapshot = () => {
    if (!tableNodeKey) {
      snapshotRef.current = null;
      return null;
    }
    const resolved = resolvePassiveTableDom(editor, tableNodeKey);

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

  return React.useSyncExternalStore(subscribe, getSnapshot, () => null);
};

const hasTableByTypeIndex = defineIndex<boolean>('table:has-tables', {
  compute: (ctx, tableType) =>
    tableType.length > 0 && ctx.nodes.byType(tableType).length > 0,
  keyed: true,
});

const getLogicalFirstRowColumnCount = (element: TableElement): number => {
  const firstRow = element.children[0];

  if (!firstRow || !ElementApi.isElement(firstRow)) return 0;

  let count = 0;

  for (const cell of firstRow.children) {
    if (!ElementApi.isElement(cell)) continue;
    const raw = (cell as { colSpan?: unknown }).colSpan;

    count +=
      typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 1;
  }

  return count;
};

/**
 * Returns `true` when the active document contains at least one table node,
 * using an incremental index so table-free documents pay zero overlay cost.
 */
export function useHasTables(): boolean {
  const editor = useEditor();
  const tableType = editor.plugin(TablePlugin).schema?.type ?? '';

  return useEditorIndex(hasTableByTypeIndex, tableType);
}

/**
 * Coordinates passive table `<colgroup>` syncing, hover-vs-selection overlay
 * mounting, busy-aware hover clear delays, and plain-click multi-cell
 * selection collapse for editors using passive table elements.
 */
export function useTableActiveOverlay(): TableActiveOverlayState {
  const editor = useEditor();
  const defaultTableWidth = usePluginStore(
    TablePlugin,
    (state) => state.defaultTableWidth
  );
  const { authoredPreview, selectedCellCount, selectedTableKey } =
    useEditorSelector(
      (innerEditor) => {
        const innerAuthored = getOptionalAuthoredRead(innerEditor);
        const authoredView = innerAuthored?.view() ?? null;
        const nextAuthoredPreview =
          authoredView !== null && 'preview' in authoredView;
        const sel = innerEditor.read.selection.value();

        if (sel === null) {
          return {
            authoredPreview: nextAuthoredPreview,
            selectedCellCount: 0,
            selectedTableKey: null,
          };
        }

        if (SelectionApi.isText(sel) && RangeApi.isCollapsed(sel)) {
          const selRoot = SelectionApi.root(sel);

          if (selRoot === innerEditor.read.view.root()) {
            const cellEntry = innerEditor.read.nodes.above({
              at: sel.anchor,
              type: TableCellPlugin,
            });

            if (!cellEntry) {
              return {
                authoredPreview: nextAuthoredPreview,
                selectedCellCount: 0,
                selectedTableKey: null,
              };
            }

            const tableEntry = innerEditor.read.nodes.above({
              at:
                selRoot === undefined
                  ? cellEntry[1]
                  : { offset: 0, path: cellEntry[1], root: selRoot },
              type: TablePlugin,
            });

            if (tableEntry) {
              return {
                authoredPreview: nextAuthoredPreview,
                selectedCellCount: 1,
                selectedTableKey: innerEditor.key(tableEntry[0]) ?? null,
              };
            }
          }
        }

        const view = innerEditor.plugin(TablePlugin).read.selection();

        return {
          authoredPreview: nextAuthoredPreview,
          selectedCellCount: view ? view.cells.length : 0,
          selectedTableKey: view?.tableKey ?? null,
        };
      },
      {
        dependsOn: ['selection', 'structure', 'authored'],
        equalityFn: (left, right) =>
          left.authoredPreview === right.authoredPreview &&
          left.selectedCellCount === right.selectedCellCount &&
          left.selectedTableKey === right.selectedTableKey,
      }
    );
  const [hovered, setHovered] = React.useState<{
    initialHoveredRowKey: NodeKey | null;
    initialPointer: TableOverlayInitialPointer | null;
    tableNodeKey: NodeKey;
  } | null>(null);
  const hoverClearTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const busyRef = React.useRef(false);
  const clearWhenIdleRef = React.useRef(false);
  const selectedLive = usePassiveTableDom(editor, selectedTableKey);
  const hoveredDom = usePassiveTableDom(editor, hovered?.tableNodeKey ?? null);

  const cancelHoverClear = React.useCallback(() => {
    clearWhenIdleRef.current = false;
    if (hoverClearTimerRef.current !== null) {
      clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
  }, []);

  const scheduleHoverClear = React.useCallback(() => {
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

  const setBusy = React.useCallback(
    (busy: boolean) => {
      busyRef.current = busy;
      if (!busy && clearWhenIdleRef.current) {
        clearWhenIdleRef.current = false;
        scheduleHoverClear();
      }
    },
    [scheduleHoverClear]
  );

  React.useLayoutEffect(() => {
    const root = editor.api.dom.root();

    if (!root) return undefined;
    const tableApi = editor.plugin(TablePlugin).api;
    const syncedTableState = new WeakMap<
      HTMLTableElement,
      Readonly<{
        colCount: number;
        columnWidths: TableElement['columnWidths'];
        defaultTableWidth: number | null;
        element: TableElement;
        layout: TableElement['layout'];
        wrapperEl: HTMLDivElement;
      }>
    >();

    const syncTables = (force = false) => {
      const liveTables = root.getElementsByTagName('table');

      if (liveTables.length === 0) return;

      for (const tableEl of liveTables) {
        if (tableEl.getAttribute('data-table-passive') !== 'true') continue;
        const wrapperEl = tableEl.closest<HTMLDivElement>(
          '[data-table-wrapper="true"]'
        );
        const hostEl = wrapperEl?.closest<HTMLElement>(
          '[data-editor-node-key]'
        );
        const tableNodeKey = hostEl?.getAttribute(
          'data-editor-node-key'
        ) as NodeKey | null;

        if (!wrapperEl || !tableNodeKey) continue;
        const element = editor.read.nodes.get(tableNodeKey, {
          type: TablePlugin,
        })?.[0];

        if (!element) continue;
        const prevSynced = syncedTableState.get(tableEl);

        if (
          !force &&
          prevSynced &&
          prevSynced.element === element &&
          prevSynced.defaultTableWidth === defaultTableWidth &&
          prevSynced.wrapperEl === wrapperEl
        ) {
          continue;
        }

        const colCount = getLogicalFirstRowColumnCount(element);

        if (
          !force &&
          prevSynced &&
          prevSynced.columnWidths === element.columnWidths &&
          prevSynced.colCount === colCount &&
          prevSynced.layout === element.layout &&
          prevSynced.defaultTableWidth === defaultTableWidth &&
          prevSynced.wrapperEl === wrapperEl
        ) {
          syncedTableState.set(tableEl, {
            ...prevSynced,
            element,
          });
          continue;
        }
        const hasStoredWidths = Boolean(
          element.columnWidths?.some(
            (width) => typeof width === 'number' && width > 0
          )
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
            colCount,
            columnWidths: element.columnWidths,
            defaultTableWidth,
            element,
            layout: element.layout,
            wrapperEl,
          });
          continue;
        }
        syncPassiveTableColumnWidths(
          tableEl,
          wrapperEl,
          element,
          tableApi.columnWidths(element),
          defaultTableWidth
        );
        syncedTableState.set(tableEl, {
          colCount,
          columnWidths: element.columnWidths,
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
  }, [defaultTableWidth, editor]);

  React.useEffect(() => {
    const root = editor.api.dom.root();

    if (!root) return undefined;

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
        null;

      if (!tableEl || !root.contains(tableEl)) {
        if (event.buttons === 0) scheduleHoverClear();
        return;
      }
      const wrapperEl = tableEl.closest<HTMLDivElement>(
        '[data-table-wrapper="true"]'
      );
      const hostEl = wrapperEl?.closest<HTMLElement>('[data-editor-node-key]');
      const tableNodeKey = hostEl?.getAttribute(
        'data-editor-node-key'
      ) as NodeKey | null;

      if (!wrapperEl || !tableNodeKey) return;
      cancelHoverClear();
      const rowEl = target.closest<HTMLTableRowElement>(
        'tr[data-editor-node-key]'
      );
      const initialHoveredRowKey =
        rowEl && tableEl.contains(rowEl)
          ? (rowEl.getAttribute('data-editor-node-key') as NodeKey | null)
          : null;

      const initialPointer: TableOverlayInitialPointer = {
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: event.pointerType,
        target,
      };

      setHovered((prev) =>
        prev?.tableNodeKey === tableNodeKey
          ? prev
          : { initialHoveredRowKey, initialPointer, tableNodeKey }
      );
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
      const selection = editor.plugin(TablePlugin).read.selection();

      if ((selection?.cells.length ?? 0) > 1) {
        const current = editor.read.selection.value();

        if (SelectionApi.isGrid(current) || SelectionApi.isNode(current)) {
          const cellEl = target.closest<HTMLTableCellElement>(
            'td[data-editor-node-key], th[data-editor-node-key]'
          );
          const cellKey = cellEl?.getAttribute(
            'data-editor-node-key'
          ) as NodeKey | null;
          const cellPath =
            (cellKey ? editor.read.nodes.get(cellKey)?.[1] : undefined) ??
            selection?.cells[0]?.[1];
          const point = cellPath ? editor.read.points.start(cellPath) : null;

          if (point) editor.update.selection.set(point);
        } else {
          editor.update.selection.collapse();
        }
      }
    };

    root.addEventListener('pointerover', handlePointerOver, { passive: true });
    root.addEventListener('pointerleave', handlePointerLeave);
    root.addEventListener('mousedown', handleMouseDown);

    return () => {
      cancelHoverClear();
      root.removeEventListener('pointerover', handlePointerOver);
      root.removeEventListener('pointerleave', handlePointerLeave);
      root.removeEventListener('mousedown', handleMouseDown);
    };
  }, [cancelHoverClear, editor, scheduleHoverClear]);

  const activeDom =
    hovered && hoveredDom
      ? {
          initialHoveredRowKey: hovered.initialHoveredRowKey,
          initialPointer: hovered.initialPointer,
          tableEl: hoveredDom.tableEl,
          tableNodeKey: hoveredDom.tableNodeKey,
          wrapperEl: hoveredDom.wrapperEl,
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
  const activeElement = useEditorSelector(
    (innerEditor) =>
      activeTableKey
        ? (innerEditor.read.nodes.get(activeTableKey, {
            type: TablePlugin,
          })?.[0] ?? null)
        : null,
    {
      dependsOn: ['structure', 'properties'],
      equalityFn: sameTableSummary,
    }
  );
  const active: TableOverlayTarget | null =
    activeDom && activeElement
      ? { ...activeDom, element: activeElement }
      : null;

  React.useEffect(() => {
    busyRef.current = false;
  }, [activeTableKey]);

  const separateSelectedToolbar =
    selectedLive && active?.tableNodeKey !== selectedLive.tableNodeKey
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
