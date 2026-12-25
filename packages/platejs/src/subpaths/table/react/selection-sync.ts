import type * as React from 'react';
import { useCallback, useRef } from 'react';

import {
  type Editor,
  type NodeKey,
  type Selection,
  pathEquals,
  rangeIsCollapsed,
  getEditableElement,
  nodeKey,
  selectionGet,
} from '../../../core';
import {
  type TableCellElement,
  TableMap,
  type TableSelection,
} from '../../../features/table';
import {
  useEditorEditableElement,
  useOptionalEditor,
} from '../../../react/primitives';
import {
  buildPhysicalToOrdinalMap,
  escapeTableAttrValue,
  readActiveTableSelection,
  resolveTableDomNode,
  useIsomorphicLayoutEffect,
} from './dom-utils';
import { useTablePointerDragSelection } from './selection-drag';

type AppliedTableSelectionAttrs = Readonly<{
  blockSelected?: boolean;
  caretColor?: boolean;
  cellSelected?: boolean;
  gridSelected?: boolean;
  edges?: string;
  expandedSelection?: boolean;
  multiRowSelection?: boolean;
  rowSelected?: boolean;
}>;

const EDGE_ATTR_BY_MASK: ReadonlyArray<string | undefined> = Object.freeze([
  undefined,
  'top',
  'bottom',
  'top bottom',
  'start',
  'top start',
  'bottom start',
  'top bottom start',
  'end',
  'top end',
  'bottom end',
  'top bottom end',
  'start end',
  'top start end',
  'bottom start end',
  'top bottom start end',
]);

function syncBooleanDataAttr(
  element: HTMLElement,
  attr: string,
  prev: boolean | undefined,
  next: boolean | undefined
): void {
  if (next) {
    if (element.getAttribute(attr) !== 'true') {
      element.setAttribute(attr, 'true');
    }
    return;
  }
  if (prev) element.removeAttribute(attr);
}

function syncAppliedTableAttrs(
  element: HTMLElement,
  prev: AppliedTableSelectionAttrs | undefined,
  next: AppliedTableSelectionAttrs | undefined
): void {
  syncBooleanDataAttr(
    element,
    'data-table-cell-selected',
    prev?.cellSelected,
    next?.cellSelected
  );
  syncBooleanDataAttr(
    element,
    'data-editor-grid-cell-selected',
    prev?.gridSelected,
    next?.gridSelected
  );
  if (next?.edges) {
    if (
      element.getAttribute('data-table-cell-selection-edges') !== next.edges
    ) {
      element.setAttribute('data-table-cell-selection-edges', next.edges);
    }
  } else if (prev?.edges) {
    element.removeAttribute('data-table-cell-selection-edges');
  }
  if (next?.caretColor) {
    if (element.style.caretColor !== 'transparent') {
      element.style.caretColor = 'transparent';
    }
  } else if (prev?.caretColor) {
    element.style.removeProperty('caret-color');
  }
  syncBooleanDataAttr(
    element,
    'data-table-block-selected',
    prev?.blockSelected,
    next?.blockSelected
  );
  syncBooleanDataAttr(
    element,
    'data-table-expanded-selection',
    prev?.expandedSelection,
    next?.expandedSelection
  );
  syncBooleanDataAttr(
    element,
    'data-multi-row-selection',
    prev?.multiRowSelection,
    next?.multiRowSelection
  );
  syncBooleanDataAttr(
    element,
    'data-table-row-selected',
    prev?.rowSelected,
    next?.rowSelected
  );
}

function computeTableSelectionAttrs(
  editor: Editor,
  editable: HTMLElement | null,
  selection: Selection,
  tableSel: TableSelection
): Readonly<{
  missingDom: boolean;
  nextApplied: Map<HTMLElement, AppliedTableSelectionAttrs>;
  tableEl: HTMLElement | null;
}> {
  const [tableNode, tablePath] = tableSel.table;
  const isTableBlockSelection =
    selection.kind === 'node' &&
    selection.paths.length > 0 &&
    selection.paths.every((selectedPath) =>
      pathEquals(selectedPath, tablePath)
    );

  const map = TableMap.get(tableNode);
  const byPhysical = map.hasSpans ? buildPhysicalToOrdinalMap(map) : null;

  type GridCellMeta = Readonly<{
    cellKey: NodeKey | null;
    cellNode: TableCellElement;
    col: number;
    colSpan: number;
    ord: number;
    physCol: number;
    physRow: number;
    row: number;
    rowSpan: number;
  }>;

  const selectedMeta: GridCellMeta[] = [];
  const selectedOrdinals = tableSel.rectangular ? null : new Set<number>();
  let minGridRow = Number.POSITIVE_INFINITY;
  let maxGridRow = Number.NEGATIVE_INFINITY;
  let minGridCol = Number.POSITIVE_INFINITY;
  let maxGridCol = Number.NEGATIVE_INFINITY;

  for (const [cellNode, cellPath] of tableSel.cells) {
    const physRow = cellPath[tablePath.length] ?? 0;
    const physCol = cellPath[tablePath.length + 1] ?? 0;
    const ord = byPhysical
      ? (byPhysical.get(`${physRow}:${physCol}`) ?? -1)
      : map.ordinalAt(physRow, physCol);
    const row = ord >= 0 ? map.cellRows[ord] : physRow;
    const col = ord >= 0 ? map.cellCols[ord] : physCol;
    const rowSpan = ord >= 0 ? map.cellRowSpans[ord] : 1;
    const colSpan = ord >= 0 ? map.cellColSpans[ord] : 1;
    if (row < minGridRow) minGridRow = row;
    if (row + rowSpan - 1 > maxGridRow) maxGridRow = row + rowSpan - 1;
    if (col < minGridCol) minGridCol = col;
    if (col + colSpan - 1 > maxGridCol) maxGridCol = col + colSpan - 1;
    if (selectedOrdinals && ord >= 0) selectedOrdinals.add(ord);
    const cellKey =
      nodeKey(editor, cellNode, tableSel.root) ??
      nodeKey(editor, cellPath, tableSel.root);
    selectedMeta.push({
      cellKey,
      cellNode,
      col,
      colSpan,
      ord,
      physCol,
      physRow,
      row,
      rowSpan,
    });
  }

  const hasEdge = (
    cell: GridCellMeta,
    side: 'bottom' | 'end' | 'start' | 'top'
  ): boolean => {
    if (tableSel.rectangular) {
      if (side === 'top') return cell.row === minGridRow;
      if (side === 'bottom') {
        return cell.row + cell.rowSpan - 1 === maxGridRow;
      }
      if (side === 'start') return cell.col === minGridCol;
      return cell.col + cell.colSpan - 1 === maxGridCol;
    }
    if (side === 'top' || side === 'bottom') {
      const neighborRow =
        side === 'top' ? cell.row - 1 : cell.row + cell.rowSpan;
      for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
        const neighborOrd = map.ordinalAt(neighborRow, c);
        if (neighborOrd < 0 || !selectedOrdinals?.has(neighborOrd)) {
          return true;
        }
      }
      return false;
    }
    const neighborCol =
      side === 'start' ? cell.col - 1 : cell.col + cell.colSpan;
    for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
      const neighborOrd = map.ordinalAt(r, neighborCol);
      if (neighborOrd < 0 || !selectedOrdinals?.has(neighborOrd)) {
        return true;
      }
    }
    return false;
  };

  const tableEl = resolveTableDomNode(
    editor,
    editable,
    tableSel.tableKey,
    tableNode
  );
  const htmlTable =
    tableEl instanceof HTMLTableElement
      ? tableEl
      : (tableEl?.querySelector<HTMLTableElement>('table') ?? null);
  const tableRows =
    !map.hasSpans && htmlTable !== null && htmlTable.rows.length === map.height
      ? htmlTable.rows
      : null;

  const nextApplied = new Map<HTMLElement, AppliedTableSelectionAttrs>();
  let missingDom = false;

  for (const cell of selectedMeta) {
    let cellEl: HTMLElement | null = null;
    if (tableRows && cell.cellKey) {
      const tr = tableRows[cell.physRow];
      const candidate = tr?.cells[cell.physCol];
      if (
        candidate &&
        candidate.getAttribute('data-editor-node-key') === cell.cellKey
      ) {
        cellEl = candidate;
      }
    }
    if (!cellEl && cell.cellKey) {
      cellEl = resolveTableDomNode(
        editor,
        editable,
        cell.cellKey,
        cell.cellNode
      );
    }
    if (!cellEl) {
      missingDom = true;
      continue;
    }

    let edges: string | undefined;
    if (!isTableBlockSelection) {
      const mask =
        (hasEdge(cell, 'top') ? 1 : 0) |
        (hasEdge(cell, 'bottom') ? 2 : 0) |
        (hasEdge(cell, 'start') ? 4 : 0) |
        (hasEdge(cell, 'end') ? 8 : 0);
      edges = EDGE_ATTR_BY_MASK[mask];
    }

    nextApplied.set(cellEl, {
      cellSelected: true,
      gridSelected: selection.kind === 'grid',
      ...(edges ? { edges } : {}),
    });
  }

  const hasExpandedCellSelection = selectedMeta.length > 1;
  const hasMultiRowSelection =
    !isTableBlockSelection &&
    tableSel.rectangular &&
    hasExpandedCellSelection &&
    maxGridRow > minGridRow;
  const caretTarget = htmlTable ?? tableEl;

  if (tableEl) {
    const tableAttrs: AppliedTableSelectionAttrs = {
      ...(isTableBlockSelection ? { blockSelected: true } : {}),
      ...(caretTarget === tableEl ? { caretColor: true } : {}),
      ...(hasExpandedCellSelection ? { expandedSelection: true } : {}),
      ...(hasMultiRowSelection ? { multiRowSelection: true } : {}),
    };
    if (
      tableAttrs.blockSelected ||
      tableAttrs.caretColor ||
      tableAttrs.expandedSelection ||
      tableAttrs.multiRowSelection
    ) {
      nextApplied.set(tableEl, tableAttrs);
    }
    if (tableEl.hasAttribute('data-widget-key')) {
      const escapedTableKey = escapeTableAttrValue(String(tableSel.tableKey));
      const portalInnerEl =
        tableEl.querySelector<HTMLElement>(
          `:scope > [data-widget-portal="true"] [data-node-key="${escapedTableKey}"]`
        ) ??
        tableEl.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"] > .editor-table, :scope > [data-widget-portal="true"] > [data-node-type="table"], :scope > [data-widget-portal="true"] > :first-child'
        );
      if (portalInnerEl && portalInnerEl !== tableEl) {
        const portalAttrs: AppliedTableSelectionAttrs = {
          ...(isTableBlockSelection ? { blockSelected: true } : {}),
          ...(hasExpandedCellSelection ? { expandedSelection: true } : {}),
          ...(hasMultiRowSelection ? { multiRowSelection: true } : {}),
        };
        if (
          portalAttrs.blockSelected ||
          portalAttrs.expandedSelection ||
          portalAttrs.multiRowSelection
        ) {
          nextApplied.set(portalInnerEl, portalAttrs);
        }
      }
    }
    if (caretTarget && caretTarget !== tableEl) {
      nextApplied.set(caretTarget, { caretColor: true });
    }
  } else {
    missingDom = true;
  }

  if (
    !isTableBlockSelection &&
    tableSel.rectangular &&
    minGridRow === maxGridRow &&
    minGridCol === 0 &&
    map.width > 0 &&
    maxGridCol >= map.width - 1
  ) {
    const rowNode = tableNode.children[minGridRow];
    const rowKey = rowNode ? nodeKey(editor, rowNode, tableSel.root) : null;
    let rowEl: HTMLElement | null = null;
    if (rowKey && tableRows) {
      const candidate = tableRows[minGridRow];
      if (
        candidate &&
        candidate.getAttribute('data-editor-node-key') === rowKey
      ) {
        rowEl = candidate;
      }
    }
    if (!rowEl && rowKey) {
      rowEl = resolveTableDomNode(editor, editable, rowKey, rowNode);
    }
    if (rowEl) {
      nextApplied.set(rowEl, { rowSelected: true });
    } else {
      missingDom = true;
    }
  }

  return { missingDom, nextApplied, tableEl };
}

export function TableSelectionAttributesSync({
  editableRef,
  editor: slotEditor,
}: Readonly<{
  editableRef?: React.RefObject<HTMLDivElement | null>;
  editor?: Editor;
}>): null {
  const ctxEditor = useOptionalEditor();
  const editableFromHook = useEditorEditableElement();
  const editor = slotEditor ?? ctxEditor;
  const appliedRef = useRef<Map<HTMLElement, AppliedTableSelectionAttrs>>(
    new Map()
  );
  const missingDomRef = useRef(false);
  const activeTableElRef = useRef<HTMLElement | null>(null);
  const pendingPostCommitSyncRef = useRef(false);
  const syncObserverRef = useRef<() => void>(() => {});

  const resolveEditable = useCallback(
    (): HTMLElement | null =>
      editableRef?.current ??
      editableFromHook ??
      (editor ? getEditableElement(editor) : undefined) ??
      null,
    [editableFromHook, editableRef, editor]
  );

  const clearApplied = useCallback(() => {
    const applied = appliedRef.current;
    missingDomRef.current = false;
    activeTableElRef.current = null;
    pendingPostCommitSyncRef.current = false;
    if (applied.size > 0) {
      for (const [element, prev] of applied) {
        syncAppliedTableAttrs(element, prev, undefined);
      }
      applied.clear();
    }
    syncObserverRef.current();
  }, []);

  const syncSelectionAttributes = useCallback((): boolean => {
    if (!editor) return false;
    const selection = selectionGet(editor);
    if (
      !selection ||
      (selection.kind === 'text' && rangeIsCollapsed(selection))
    ) {
      if (appliedRef.current.size > 0 || missingDomRef.current) {
        clearApplied();
      }
      return false;
    }

    const tableSel = readActiveTableSelection(editor);
    if (
      !tableSel ||
      tableSel.cells.length === 0 ||
      (selection.kind === 'text' && tableSel.cells.length <= 1)
    ) {
      if (appliedRef.current.size > 0 || missingDomRef.current) {
        clearApplied();
      }
      return false;
    }

    const { missingDom, nextApplied, tableEl } = computeTableSelectionAttrs(
      editor,
      resolveEditable(),
      selection,
      tableSel
    );

    const prevApplied = appliedRef.current;
    for (const [element, prev] of prevApplied) {
      if (!nextApplied.has(element)) {
        syncAppliedTableAttrs(element, prev, undefined);
      }
    }
    for (const [element, next] of nextApplied) {
      syncAppliedTableAttrs(element, prevApplied.get(element), next);
    }
    appliedRef.current = nextApplied;
    missingDomRef.current = missingDom;
    activeTableElRef.current = tableEl;
    syncObserverRef.current();

    return missingDom;
  }, [clearApplied, editor, resolveEditable]);

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    let disposed = false;
    let pendingResync = false;
    let domObserver: MutationObserver | null = null;
    let observedTable: HTMLElement | null = null;
    let observedParent: HTMLElement | null = null;
    let observedFallbackRoot: HTMLElement | null = null;

    const scheduleResync = () => {
      if (pendingResync || disposed) return;
      pendingResync = true;
      queueMicrotask(() => {
        pendingResync = false;
        if (disposed) return;
        syncSelectionAttributes();
      });
    };

    const syncObserver = () => {
      const editable = resolveEditable();
      const needsWatch =
        (appliedRef.current.size > 0 || missingDomRef.current) &&
        editable !== null;

      if (!needsWatch) {
        domObserver?.disconnect();
        observedTable = null;
        observedParent = null;
        observedFallbackRoot = null;
        return;
      }
      if (typeof MutationObserver === 'undefined') return;

      const targetTable =
        activeTableElRef.current && activeTableElRef.current.isConnected
          ? activeTableElRef.current
          : null;
      const targetParent = targetTable?.parentElement ?? null;
      const fallbackRoot = targetTable ? null : editable;

      if (
        domObserver &&
        observedTable === targetTable &&
        observedParent === targetParent &&
        observedFallbackRoot === fallbackRoot
      ) {
        return;
      }

      domObserver?.disconnect();
      domObserver ??= new MutationObserver((records) => {
        if (disposed) return;
        if (missingDomRef.current || pendingPostCommitSyncRef.current) {
          pendingPostCommitSyncRef.current = false;
          syncSelectionAttributes();
          return;
        }
        if (appliedRef.current.size === 0) return;
        if (activeTableElRef.current && !activeTableElRef.current.isConnected) {
          syncSelectionAttributes();
          return;
        }
        for (const record of records) {
          if (
            record.type === 'attributes' &&
            appliedRef.current.has(record.target as HTMLElement)
          ) {
            syncSelectionAttributes();
            return;
          }
        }
        for (const element of appliedRef.current.keys()) {
          if (!element.isConnected) {
            syncSelectionAttributes();
            return;
          }
        }
      });

      if (targetTable) {
        domObserver.observe(targetTable, {
          attributeFilter: [
            'data-multi-row-selection',
            'data-table-block-selected',
            'data-table-cell-selected',
            'data-table-cell-selection-edges',
            'data-table-expanded-selection',
            'data-table-row-selected',
          ],
          attributes: true,
          childList: true,
          subtree: true,
        });
        if (targetParent && targetParent !== targetTable) {
          domObserver.observe(targetParent, { childList: true });
        }
      } else if (fallbackRoot) {
        domObserver.observe(fallbackRoot, { childList: true, subtree: true });
      }

      observedTable = targetTable;
      observedParent = targetParent;
      observedFallbackRoot = fallbackRoot;
    };

    syncObserverRef.current = syncObserver;

    if (syncSelectionAttributes()) {
      scheduleResync();
    }

    const stopCommit = editor.subscribeCommit((commit) => {
      if (
        appliedRef.current.size === 0 &&
        !missingDomRef.current &&
        !commit.selectionChanged &&
        !commit.changed.hasAny('selection')
      ) {
        return;
      }
      const hadStructureOrProps =
        commit.changed.has('structure') || commit.changed.has('properties');
      const missingDom = syncSelectionAttributes();
      if (missingDom || (appliedRef.current.size > 0 && hadStructureOrProps)) {
        pendingPostCommitSyncRef.current = true;
        scheduleResync();
      }
    });

    return () => {
      disposed = true;
      syncObserverRef.current = () => {};
      domObserver?.disconnect();
      stopCommit();
      clearApplied();
    };
  }, [clearApplied, editor, resolveEditable, syncSelectionAttributes]);

  useIsomorphicLayoutEffect(() => {
    if (missingDomRef.current || pendingPostCommitSyncRef.current) {
      pendingPostCommitSyncRef.current = false;
      syncSelectionAttributes();
      return;
    }
    const applied = appliedRef.current;
    if (applied.size === 0) return;
    for (const element of applied.keys()) {
      if (!element.isConnected) {
        syncSelectionAttributes();
        return;
      }
    }
  });

  useTablePointerDragSelection(
    editor,
    resolveEditable,
    syncSelectionAttributes
  );

  return null;
}
