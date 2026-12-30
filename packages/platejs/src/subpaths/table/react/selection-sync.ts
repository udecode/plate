import { useCallback, useRef } from 'react';

import {
  type Editor,
  hasEdits,
  isCollapsed,
  type NodeKey,
  type Selection,
  selectionOf,
} from '../../../core';
import {
  openTableGrid,
  TableMap,
  type TableSelection,
} from '../../../features/table';
import { findCellSlotInGrid } from '../../../features/table/grid';
import { type SlotProps, useOptionalEditor } from '../../../react';
import {
  escapeTableAttrValue,
  getEditorEditable,
  getTableRowKeys,
  keyOfElement,
  observeTableDomMutations,
  readActiveTableSelection,
  resolveTableDomNode,
  useIsomorphicLayoutEffect,
  useTableEditableElement,
} from './dom-utils';
import { useTablePointerDragSelection } from './selection-drag';

type AppliedAttrs = Readonly<{
  blockSelected?: boolean;
  caretColor?: boolean;
  cellSelected?: boolean;
  edges?: string;
  expandedSelection?: boolean;
  gridSelected?: boolean;
  multiRowSelection?: boolean;
  rowSelected?: boolean;
}>;

const BOOL_ATTRS: ReadonlyArray<readonly [keyof AppliedAttrs, string]> = [
  ['cellSelected', 'data-table-cell-selected'],
  ['gridSelected', 'data-editor-grid-cell-selected'],
  ['blockSelected', 'data-table-block-selected'],
  ['expandedSelection', 'data-table-expanded-selection'],
  ['multiRowSelection', 'data-multi-row-selection'],
  ['rowSelected', 'data-table-row-selected'],
];

const EDGE_ATTR_BY_MASK = Object.freeze([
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

function syncAppliedTableAttrs(
  el: HTMLElement,
  prev: AppliedAttrs | undefined,
  next: AppliedAttrs | undefined
): void {
  for (const [key, attr] of BOOL_ATTRS) {
    if (next?.[key]) {
      if (el.getAttribute(attr) !== 'true') el.setAttribute(attr, 'true');
    } else if (prev?.[key]) el.removeAttribute(attr);
  }
  if (next?.edges) {
    if (el.getAttribute('data-table-cell-selection-edges') !== next.edges) {
      el.setAttribute('data-table-cell-selection-edges', next.edges);
    }
  } else if (prev?.edges) el.removeAttribute('data-table-cell-selection-edges');
  if (next?.caretColor) {
    if (el.style.caretColor !== 'transparent') {
      el.style.caretColor = 'transparent';
    }
  } else if (prev?.caretColor) el.style.removeProperty('caret-color');
}

function computeTableSelectionAttrs(
  editor: Editor,
  editable: HTMLElement | null,
  selection: Selection,
  tableSel: TableSelection
) {
  const [tableNode, tableKey] = tableSel.table;
  const isBlockSel =
    selection.kind === 'node' &&
    selection.keys.length > 0 &&
    selection.keys.every((k) => k === tableKey);
  const grid = openTableGrid(editor, tableKey);
  const map = TableMap.get(tableNode);
  const { minRow, maxRow, minCol, maxCol } = tableSel.bounds;
  const selectedKeys = tableSel.rectangular ? null : new Set<NodeKey>();

  const selectedMeta = tableSel.cells.map(([cellNode, cellKey]) => {
    const slot = grid ? findCellSlotInGrid(grid, cellKey) : null;
    if (selectedKeys) selectedKeys.add(cellKey);
    return {
      cellKey,
      cellNode,
      col: slot?.col ?? 0,
      colSpan: slot?.colSpan ?? 1,
      row: slot?.row ?? 0,
      rowSpan: slot?.rowSpan ?? 1,
    };
  });

  const hasEdge = (
    cell: (typeof selectedMeta)[number],
    side: 'bottom' | 'end' | 'start' | 'top'
  ): boolean => {
    if (tableSel.rectangular) {
      if (side === 'top') return cell.row === minRow;
      if (side === 'bottom') return cell.row + cell.rowSpan - 1 === maxRow;
      return side === 'start'
        ? cell.col === minCol
        : cell.col + cell.colSpan - 1 === maxCol;
    }
    if (!grid) return true;
    if (side === 'top' || side === 'bottom') {
      const nr = side === 'top' ? cell.row - 1 : cell.row + cell.rowSpan;
      for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
        const neighbor =
          nr >= 0 && nr < grid.rows ? grid.cell(nr, c)?.key : undefined;
        if (!neighbor || !selectedKeys?.has(neighbor)) return true;
      }
      return false;
    }
    const nc = side === 'start' ? cell.col - 1 : cell.col + cell.colSpan;
    for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
      const neighbor =
        nc >= 0 && nc < grid.columns ? grid.cell(r, nc)?.key : undefined;
      if (!neighbor || !selectedKeys?.has(neighbor)) return true;
    }
    return false;
  };

  const tableEl = resolveTableDomNode(editor, editable, tableKey, tableNode);
  const htmlTable =
    tableEl instanceof HTMLTableElement
      ? tableEl
      : (tableEl?.querySelector<HTMLTableElement>('table') ?? null);
  const tableRows =
    !map.hasSpans && htmlTable && htmlTable.rows.length === map.height
      ? htmlTable.rows
      : null;

  const nextApplied = new Map<HTMLElement, AppliedAttrs>();
  let missingDom = false;
  for (const cell of selectedMeta) {
    let cellEl: HTMLElement | null = null;
    if (tableRows) {
      const cand = tableRows[cell.row]?.cells[cell.col];
      if (cand?.getAttribute('data-editor-node-key') === cell.cellKey) {
        cellEl = cand;
      }
    }
    if (!cellEl) {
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
    const edges = isBlockSel
      ? undefined
      : EDGE_ATTR_BY_MASK[
          (hasEdge(cell, 'top') ? 1 : 0) |
            (hasEdge(cell, 'bottom') ? 2 : 0) |
            (hasEdge(cell, 'start') ? 4 : 0) |
            (hasEdge(cell, 'end') ? 8 : 0)
        ];
    nextApplied.set(cellEl, {
      cellSelected: true,
      gridSelected: selection.kind === 'grid',
      ...(edges ? { edges } : {}),
    });
  }

  const expandedSelection = selectedMeta.length > 1;
  const multiRowSelection =
    !isBlockSel && tableSel.rectangular && expandedSelection && maxRow > minRow;
  const caretTarget = htmlTable ?? tableEl;
  if (tableEl) {
    const sharedAttrs: AppliedAttrs = {
      ...(isBlockSel ? { blockSelected: true } : {}),
      ...(expandedSelection ? { expandedSelection: true } : {}),
      ...(multiRowSelection ? { multiRowSelection: true } : {}),
    };
    const tableAttrs: AppliedAttrs = {
      ...sharedAttrs,
      ...(caretTarget === tableEl ? { caretColor: true } : {}),
    };
    if (Object.keys(tableAttrs).length) nextApplied.set(tableEl, tableAttrs);
    if (
      tableEl.hasAttribute('data-widget-key') &&
      Object.keys(sharedAttrs).length
    ) {
      const esc = escapeTableAttrValue(String(tableKey));
      const portalInnerEl =
        tableEl.querySelector<HTMLElement>(
          `:scope > [data-widget-portal="true"] [data-node-key="${esc}"]`
        ) ??
        tableEl.querySelector<HTMLElement>(
          ':scope > [data-widget-portal="true"] > .editor-table, :scope > [data-widget-portal="true"] > [data-node-type="table"], :scope > [data-widget-portal="true"] > :first-child'
        );
      if (portalInnerEl && portalInnerEl !== tableEl) {
        nextApplied.set(portalInnerEl, sharedAttrs);
      }
    }
    if (caretTarget && caretTarget !== tableEl) {
      nextApplied.set(caretTarget, { caretColor: true });
    }
  } else {
    missingDom = true;
  }

  if (
    !isBlockSel &&
    tableSel.rectangular &&
    minRow === maxRow &&
    minCol === 0 &&
    map.width > 0 &&
    maxCol >= map.width - 1
  ) {
    const rowNode = tableNode.children[minRow];
    const rowKey =
      (rowNode ? keyOfElement(editor, rowNode, tableSel.root) : null) ??
      getTableRowKeys(editor, tableKey)[minRow] ??
      null;
    const domRow = tableRows?.[minRow] ?? null;
    let rowEl: HTMLElement | null =
      rowKey && domRow?.getAttribute('data-editor-node-key') === rowKey
        ? domRow
        : null;
    if (!rowEl && rowKey) {
      rowEl = resolveTableDomNode(editor, editable, rowKey, rowNode);
    }
    if (rowEl) nextApplied.set(rowEl, { rowSelected: true });
    else missingDom = true;
  }
  return { missingDom, nextApplied, tableEl };
}

export function TableSelectionAttributesSync({
  editor: slotEditor,
  mounted,
}: Partial<SlotProps> = {}): null {
  const ctxEditor = useOptionalEditor();
  const editor = slotEditor ?? ctxEditor;
  const editableFromHook = useTableEditableElement(editor);
  const appliedRef = useRef<Map<HTMLElement, AppliedAttrs>>(new Map());
  const missingDomRef = useRef(false);
  const activeTableElRef = useRef<HTMLElement | null>(null);
  const pendingPostCommitSyncRef = useRef(false);
  const syncObserverRef = useRef<() => void>(() => {});

  const resolveEditable = useCallback(
    (): HTMLElement | null =>
      mounted?.host ??
      editableFromHook ??
      (editor ? getEditorEditable(editor) : null),
    [editableFromHook, editor, mounted]
  );

  const clearApplied = useCallback(() => {
    missingDomRef.current = false;
    activeTableElRef.current = null;
    pendingPostCommitSyncRef.current = false;
    for (const [el, prev] of appliedRef.current) {
      syncAppliedTableAttrs(el, prev, undefined);
    }
    appliedRef.current.clear();
    syncObserverRef.current();
  }, []);

  const syncSelectionAttributes = useCallback((): boolean => {
    if (!editor) return false;
    const sel = selectionOf(editor);
    const clear = () => {
      if (appliedRef.current.size || missingDomRef.current) clearApplied();
      return false;
    };
    if (!sel || (sel.kind === 'text' && isCollapsed(sel.range))) return clear();
    const tableSel = readActiveTableSelection(editor);
    if (
      !tableSel?.cells.length ||
      (sel.kind === 'text' && tableSel.cells.length <= 1)
    ) {
      return clear();
    }
    const { missingDom, nextApplied, tableEl } = computeTableSelectionAttrs(
      editor,
      resolveEditable(),
      sel,
      tableSel
    );
    const prevApplied = appliedRef.current;
    for (const [el, prev] of prevApplied) {
      if (!nextApplied.has(el)) syncAppliedTableAttrs(el, prev, undefined);
    }
    for (const [el, next] of nextApplied) {
      syncAppliedTableAttrs(el, prevApplied.get(el), next);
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
    let stopDomWatch: (() => void) | null = null;
    let watchedEditable: HTMLElement | null = null;

    const scheduleResync = () => {
      if (pendingResync || disposed) return;
      pendingResync = true;
      queueMicrotask(() => {
        pendingResync = false;
        if (!disposed) syncSelectionAttributes();
      });
    };

    const syncObserver = () => {
      const editable = resolveEditable();
      if ((!appliedRef.current.size && !missingDomRef.current) || !editable) {
        stopDomWatch?.();
        stopDomWatch = null;
        watchedEditable = null;
        return;
      }
      if (stopDomWatch && watchedEditable === editable) return;
      stopDomWatch?.();
      watchedEditable = editable;
      stopDomWatch = observeTableDomMutations(
        editable,
        (records) => {
          if (disposed) return;
          if (missingDomRef.current || pendingPostCommitSyncRef.current) {
            pendingPostCommitSyncRef.current = false;
            syncSelectionAttributes();
            return;
          }
          if (
            !appliedRef.current.size ||
            (activeTableElRef.current && !activeTableElRef.current.isConnected)
          ) {
            if (appliedRef.current.size) syncSelectionAttributes();
            return;
          }
          if (
            records.some(
              (r) =>
                r.type === 'attributes' &&
                appliedRef.current.has(r.target as HTMLElement)
            ) ||
            Array.from(appliedRef.current.keys()).some((el) => !el.isConnected)
          ) {
            syncSelectionAttributes();
          }
        },
        {
          attributeFilter: [
            'data-table-cell-selected',
            'data-table-block-selected',
            'data-table-expanded-selection',
            'data-table-row-selected',
            'data-table-cell-selection-edges',
          ],
        }
      );
    };

    syncObserverRef.current = syncObserver;
    if (syncSelectionAttributes()) scheduleResync();
    const stopCommit = editor.subscribe((receipt) => {
      const selChanged = receipt.before.selection !== receipt.after.selection;
      const docChanged = hasEdits(receipt);
      if (!appliedRef.current.size && !missingDomRef.current && !selChanged) {
        return;
      }
      const missingDom = syncSelectionAttributes();
      if (missingDom || (appliedRef.current.size > 0 && docChanged)) {
        pendingPostCommitSyncRef.current = true;
        scheduleResync();
      }
    });
    return () => {
      disposed = true;
      syncObserverRef.current = () => {};
      stopDomWatch?.();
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
    for (const el of appliedRef.current.keys()) {
      if (!el.isConnected) {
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
