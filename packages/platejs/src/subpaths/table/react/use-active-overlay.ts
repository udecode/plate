import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {
  type Editor,
  getEditorRootElement,
  hasPlugin,
  type NodeKey,
  nodeKey,
  nodesGet,
  pointsStart,
  rangeIsCollapsed,
  selectionGet,
} from '../../../core';
import {
  resolveTableConfig,
  type TableElement,
  tableSelection,
} from '../../../features/table';
import {
  useEditorEditableElement,
  useEditorSelector,
  useOptionalEditor,
} from '../../../react/primitives';
import {
  findTableHostFromEl,
  findTablePathByKeyOrElement,
  getEditorEditable,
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
  syncPassiveTableWidthsIfNeeded,
  usePassiveTableDom,
} from './passive-table';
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
  const { authoredPreview } = readAuthoredViewState(ed);
  let defaultTableWidth: number | null = null;
  try {
    const raw = hasPlugin(ed, 'table')
      ? resolveTableConfig(ed).defaultTableWidth
      : undefined;
    defaultTableWidth = typeof raw === 'number' ? raw : null;
  } catch {
    // TablePlugin may be absent when overlay mounts.
  }

  const loc = resolveTableLocation(ed);
  if (!loc?.tableKey) {
    return {
      authoredPreview,
      defaultTableWidth,
      selectedCellCount: 0,
      selectedTableKey: null as NodeKey | null,
    };
  }
  let selectedCellCount = 1;
  const sel = selectionGet(ed);
  if (sel && 'paths' in sel && Array.isArray(sel.paths)) {
    selectedCellCount = sel.paths.length;
  } else if (!(sel?.kind === 'text' && rangeIsCollapsed(sel))) {
    try {
      const tableSel = tableSelection(ed);
      if (tableSel?.cells.length) selectedCellCount = tableSel.cells.length;
    } catch {
      // Fallback to single-cell count when selection is detached.
    }
  }
  return {
    authoredPreview,
    defaultTableWidth,
    selectedCellCount,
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
      editableRoot ?? getEditorRootElement(editor) ?? getEditorEditable(editor);
    if (!root) return undefined;

    const synced = new WeakMap<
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
      for (const tableEl of root.getElementsByTagName('table')) {
        if (tableEl.getAttribute('data-table-passive') !== 'true') continue;
        const host = findTableHostFromEl(tableEl);
        const element = host
          ? findTablePathByKeyOrElement(editor, host.rawKey)?.[0]
          : null;
        if (!host || !element) continue;

        const displayWidths = resolveDisplayTableColumnWidths(element, editor);
        const prev = synced.get(tableEl);
        if (
          !force &&
          prev?.element === element &&
          prev.authoredPreview === authoredPreview &&
          prev.defaultTableWidth === defaultTableWidth &&
          prev.wrapperEl === host.wrapperEl
        ) {
          continue;
        }
        const colCount = getLogicalFirstRowColumnCount(element);
        const nextState = {
          authoredPreview,
          colCount,
          columnWidths: displayWidths,
          defaultTableWidth,
          element,
          layout: element.layout,
          wrapperEl: host.wrapperEl,
        };
        if (
          !force &&
          prev &&
          sameWidthArrays(prev.columnWidths, displayWidths) &&
          prev.authoredPreview === authoredPreview &&
          prev.colCount === colCount &&
          prev.layout === element.layout &&
          prev.defaultTableWidth === defaultTableWidth &&
          prev.wrapperEl === host.wrapperEl
        ) {
          synced.set(tableEl, nextState);
          continue;
        }
        syncPassiveTableWidthsIfNeeded(
          editor,
          tableEl,
          host.wrapperEl,
          element,
          defaultTableWidth,
          displayWidths
        );
        synced.set(tableEl, nextState);
      }
    };

    syncTables();
    const stopCommit = editor.subscribeCommit(({ changed }) => {
      if (
        changed.has('document') &&
        (changed.has('structure') || changed.has('properties'))
      ) {
        syncTables();
      }
    });
    const stopRemount = subscribePassiveTableRemount(editor, (force) =>
      syncTables(force)
    );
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
) {
  const [hovered, setHovered] = useState<HoveredTableSnapshot | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);
  const clearWhenIdleRef = useRef(false);
  const hoveredRef = useRef(hovered);
  useIsomorphicLayoutEffect(() => {
    hoveredRef.current = hovered;
  }, [hovered]);

  const cancelHoverClear = useCallback(() => {
    clearWhenIdleRef.current = false;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleHoverClear = useCallback(() => {
    if (busyRef.current) {
      clearWhenIdleRef.current = true;
      return;
    }
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (busyRef.current) clearWhenIdleRef.current = true;
      else setHovered((prev) => (prev === null ? prev : null));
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
      editableRoot ?? getEditorRootElement(editor) ?? getEditorEditable(editor);
    if (!root) return undefined;

    const activate = (
      tableEl: HTMLTableElement,
      target: Element,
      initialPointer: TableOverlayInitialPointer
    ) => {
      const host = findTableHostFromEl(tableEl);
      if (!host) return;
      const entry = findTablePathByKeyOrElement(editor, host.rawKey);
      const tableNodeKey =
        (entry ? nodeKey(editor, entry[1]) : null) ?? host.rawKey;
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
        prev.wrapperEl === host.wrapperEl &&
        prev.initialHoveredRowKey === initialHoveredRowKey
          ? prev
          : {
              initialHoveredRowKey,
              initialPointer,
              tableEl,
              tableNodeKey,
              wrapperEl: host.wrapperEl,
            }
      );
    };

    const handlePointerOver = (event: PointerEvent) => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      const wrapper = target.closest<HTMLDivElement>(
        '[data-table-wrapper="true"]'
      );
      const tableEl =
        target.closest<HTMLTableElement>('table[data-table-passive="true"]') ??
        wrapper?.querySelector<HTMLTableElement>(
          ':scope > table[data-table-passive="true"]'
        ) ??
        wrapper?.querySelector<HTMLTableElement>(':scope > table') ??
        null;
      if (!tableEl || !root.contains(tableEl)) {
        if (event.buttons === 0 && hoveredRef.current) scheduleHoverClear();
        return;
      }
      activate(tableEl, target, {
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
        cur?.tableEl.isConnected &&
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
      if (
        event.button !== 0 ||
        event.ctrlKey ||
        !target.closest('table[data-table-passive="true"]')
      ) {
        return;
      }
      const sel = selectionGet(editor);
      if (
        sel &&
        'paths' in sel &&
        Array.isArray(sel.paths) &&
        sel.paths.length > 1
      ) {
        const cellKey = target
          .closest<HTMLTableCellElement>(
            'td[data-editor-node-key], th[data-editor-node-key]'
          )
          ?.getAttribute('data-editor-node-key') as NodeKey | null;
        const cellPath =
          (cellKey ? nodesGet(editor, cellKey)?.[1] : undefined) ??
          sel.paths[0];
        const pt = cellPath ? pointsStart(editor, cellPath) : null;
        if (pt) {
          editor.tx((tx) =>
            tx.setSelection({ anchor: pt, focus: pt, kind: 'text' })
          );
        }
      }
    };

    const seedHoveredTable = () => {
      try {
        const seeded =
          root.querySelector<HTMLTableElement>(
            'table[data-table-passive="true"]:hover'
          ) ??
          root
            .querySelector<HTMLDivElement>('[data-table-wrapper="true"]:hover')
            ?.querySelector<HTMLTableElement>(
              ':scope > table[data-table-passive="true"]'
            ) ??
          null;
        if (seeded && root.contains(seeded)) {
          const target =
            seeded.querySelector<HTMLTableRowElement>(
              'tr[data-editor-node-key]:hover, tr[data-node-key]:hover'
            ) ?? seeded;
          const r = target.getBoundingClientRect();
          activate(seeded, target, {
            buttons: 0,
            clientX: r.left + r.width / 2,
            clientY: r.top + r.height / 2,
            pointerType: 'mouse',
            target,
          });
        }
      } catch {
        // Environments like jsdom may reject :hover selector queries.
      }
    };

    seedHoveredTable();
    const stopRemount = subscribePassiveTableRemount(editor, seedHoveredTable);
    const stopDomMount = subscribeAnyPassiveTableDomMount(
      editor,
      seedHoveredTable
    );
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
    equalityFn: (a, b) =>
      a.authoredPreview === b.authoredPreview &&
      a.defaultTableWidth === b.defaultTableWidth &&
      a.selectedCellCount === b.selectedCellCount &&
      a.selectedTableKey === b.selectedTableKey,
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
    (hovered?.tableEl.isConnected && hovered.wrapperEl.isConnected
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
          ...resolvedHoveredDom,
        }
      : selectedLive
        ? { initialHoveredRowKey: null, initialPointer: null, ...selectedLive }
        : null;

  const activeTableKey = activeDom?.tableNodeKey ?? null;
  const tableDocVersion = useTableCommitVersion(editor, [
    'structure',
    'properties',
    'replace',
  ]);
  void tableDocVersion;
  const nextActiveElement =
    editor && activeTableKey
      ? (findTablePathByKeyOrElement(editor, activeTableKey)?.[0] ?? null)
      : null;
  const [stableActiveElement, setStableActiveElement] =
    useState<TableElement | null>(nextActiveElement);
  const sameActive = sameTableSummary(stableActiveElement, nextActiveElement);
  if (!sameActive) setStableActiveElement(nextActiveElement);
  const activeElement = sameActive ? stableActiveElement : nextActiveElement;
  const active: TableOverlayTarget | null =
    activeDom && activeElement
      ? { ...activeDom, element: activeElement }
      : null;

  useEffect(() => resetBusy(), [activeTableKey, resetBusy]);

  return {
    active,
    authoredPreview,
    selectedCellCount,
    selectedTableKey,
    separateSelectedToolbar:
      selectedLive &&
      String(active?.tableNodeKey ?? '') !== String(selectedLive.tableNodeKey)
        ? selectedLive
        : null,
    setBusy,
  };
}
