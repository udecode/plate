import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { Editor, NodeKey } from '../../../core';
import type { TableElement } from '../../../features/table';
import {
  useEditorEditableElement,
  useEditorSelector,
  useOptionalEditor,
} from '../../react';
import {
  findTablePathByKeyOrElement,
  getLogicalFirstRowColumnCount,
  readAuthoredViewState,
  resolveDisplayTableColumnWidths,
  resolveTableLocation,
  sameTableSummary,
  sameWidthArrays,
  useIsomorphicLayoutEffect,
  useTableCommitVersion,
} from './dom-utils';
import {
  notifyAllPassiveTableDomMounts,
  subscribeAnyPassiveTableDomMount,
  subscribePassiveTableRemount,
  syncPassiveTableColumnWidths,
  usePassiveTableDom,
} from './passive-table';
import { TablePlugin } from './plugin';
import type {
  TableActiveOverlayState,
  TableOverlayInitialPointer,
  TableOverlayTarget,
} from './types';

type HoveredTableSnapshot = Readonly<{
  initialHoveredRowKey: NodeKey | null;
  initialPointer: TableOverlayInitialPointer | null;
  tableEl: HTMLTableElement;
  tableNodeKey: NodeKey;
  wrapperEl: HTMLDivElement;
}>;

function selectActiveTableOverlaySummary(ed: Editor) {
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
}

function useSyncPassiveTables(
  editor: Editor | null,
  editableRoot: HTMLElement | null,
  authoredPreview: boolean,
  defaultTableWidth: number | null
): void {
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
}

function useHoveredTableTracker(
  editor: Editor | null,
  editableRoot: HTMLElement | null
): {
  readonly hovered: HoveredTableSnapshot | null;
  readonly resetBusy: () => void;
  readonly setBusy: (busy: boolean) => void;
} {
  const [hovered, setHovered] = useState<HoveredTableSnapshot | null>(null);
  const hoverClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);
  const clearWhenIdleRef = useRef(false);
  const hoveredRef = useRef(hovered);

  useIsomorphicLayoutEffect(() => {
    hoveredRef.current = hovered;
  }, [hovered]);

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

  const resetBusy = useCallback(() => {
    busyRef.current = false;
  }, []);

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

  return { hovered, resetBusy, setBusy };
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
  } = useEditorSelector(selectActiveTableOverlaySummary, {
    dependsOn: ['selection', 'structure', 'authored', 'configuration'],
    equalityFn: (left, right) =>
      left.authoredPreview === right.authoredPreview &&
      left.defaultTableWidth === right.defaultTableWidth &&
      left.selectedCellCount === right.selectedCellCount &&
      left.selectedTableKey === right.selectedTableKey,
  });

  const { hovered, resetBusy, setBusy } = useHoveredTableTracker(
    editor,
    editableRoot
  );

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

  useSyncPassiveTables(
    editor,
    editableRoot,
    authoredPreview,
    defaultTableWidth
  );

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
    resetBusy();
  }, [activeTableKey, resetBusy]);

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
