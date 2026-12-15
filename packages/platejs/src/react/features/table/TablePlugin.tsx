import * as React from 'react';

import {
  type EditorCoreUpdateTransaction,
  ElementApi,
  type NodeKey,
  NodeApi,
  PathApi,
  PointApi,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../../../core';
import { isComposingKeyEvent, readComposedSelectionRange } from '../../../dom';
import {
  clearEditableDOMSelection,
  getSelection,
  isHotkey,
  readDOMSelectionRange,
  subscribeEditorDOMScope,
  usesAppleDOMHotkeys,
  writeEditableDOMSelection,
} from '../../../dom/plite-dom.internal';
import {
  readShownPreview,
  scheduleAfterCommitNotification,
} from '../../../facade';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from '../../../features/table/lib/BaseTablePlugin';
import {
  createTableNodeSelection,
  getTableSelectionExpansion,
  getTableSelectionNeighbor,
  isRectangularTableSelection,
  readTableSelection,
  type TableSelectionView,
} from '../../../features/table/lib/internal/selection';
import {
  extractTableTextGrid,
  serializeTabSeparated,
} from '../../../features/table/lib/internal/tabularText';
import { failInvariant } from '../../../internal/failInvariant';
import { type Editor, toReactPlugin } from '../../core';
import { useEditorContext } from '../../internal/plite-components';

const readInternalSelection = (
  editor: Editor,
  at?: Parameters<typeof readTableSelection>[1]['at']
) =>
  editor.read((state) =>
    readTableSelection(state, {
      at,
      cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
      tableType: editor.plugin(BaseTablePlugin).schema.type,
    })
  );

const TABLE_CLIPBOARD_BRIDGE_TIMEOUT_MS = 150;

const TABLE_CLIPBOARD_SELECTION_BRIDGE = new WeakMap<Editor, () => void>();

const clearTableClipboardSelectionBridge = (editor: Editor) => {
  const clear = TABLE_CLIPBOARD_SELECTION_BRIDGE.get(editor);

  if (!clear) return;
  TABLE_CLIPBOARD_SELECTION_BRIDGE.delete(editor);
  clear();
};

// iOS Safari suppresses copy/cut events when multi-cell NodeSelection leaves
// the DOM selection empty. Placing a transient DOM range across the selected
// cells on Mod+C/X lets WebKit dispatch the native clipboard event into
// TablePlugin's copy/cut handlers, which then clear it immediately.
const bridgeTableClipboardSelection = (editor: Editor) => {
  const view = readInternalSelection(editor);

  if (
    !view ||
    view.cellEntries.length <= 1 ||
    !isRectangularTableSelection(view)
  ) {
    return false;
  }

  const editable = editor.api.dom.editable(view.root);
  const root = editable
    ? (editable.getRootNode() as Document | ShadowRoot)
    : null;
  const domSelection = root && getSelection(root);

  if (
    !editable ||
    !domSelection ||
    (domSelection.rangeCount > 0 && !domSelection.isCollapsed)
  ) {
    return false;
  }

  const firstCell = editor.api.dom.resolveDOMNode(view.cellEntries[0][0]);
  const lastCellEntry = view.cellEntries.at(-1);
  const lastCell =
    lastCellEntry && editor.api.dom.resolveDOMNode(lastCellEntry[0]);

  if (!firstCell || !lastCell) return false;

  clearTableClipboardSelectionBridge(editor);

  const [startCell, endCell] =
    firstCell.compareDocumentPosition(lastCell) &
    firstCell.DOCUMENT_POSITION_PRECEDING
      ? [lastCell, firstCell]
      : [firstCell, lastCell];

  const endOffset = endCell.childNodes.length;

  if (
    !writeEditableDOMSelection(
      editable,
      {
        anchor: [startCell, 0],
        focus: [endCell, endOffset],
      },
      { policy: 'focused' }
    )
  ) {
    return false;
  }

  let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  const matchesBridgedRange = (activeEditable: HTMLElement) => {
    const activeRoot = activeEditable.getRootNode() as Document | ShadowRoot;
    const currentSelection = getSelection(activeRoot);

    if (!currentSelection) return false;

    const currentRange =
      ('host' in activeRoot
        ? readComposedSelectionRange(activeEditable, currentSelection)
        : null) ??
      (currentSelection.rangeCount > 0
        ? readDOMSelectionRange(currentSelection)
        : null);

    if (!currentRange) return false;

    return (
      currentRange.startContainer === startCell &&
      currentRange.startOffset === 0 &&
      currentRange.endContainer === endCell &&
      currentRange.endOffset === endOffset
    );
  };
  const cleanup = (requireBridgedMatch = false) => {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
      timer = null;
    }

    const activeEditable = editor.api.dom.editable(view.root) ?? editable;

    if (
      (readInternalSelection(editor)?.cellEntries.length ?? 0) > 1 &&
      (!requireBridgedMatch || matchesBridgedRange(activeEditable))
    ) {
      clearEditableDOMSelection(activeEditable, { policy: 'owned' });
    }
  };

  timer = globalThis.setTimeout(() => {
    if (TABLE_CLIPBOARD_SELECTION_BRIDGE.get(editor) === cleanup) {
      TABLE_CLIPBOARD_SELECTION_BRIDGE.delete(editor);
      cleanup(true);
    }
  }, TABLE_CLIPBOARD_BRIDGE_TIMEOUT_MS);
  TABLE_CLIPBOARD_SELECTION_BRIDGE.set(editor, cleanup);

  return true;
};

const writeTableSelection = (
  editor: Editor,
  data: Pick<DataTransfer, 'getData' | 'setData'>
): 'rejected' | 'unhandled' | 'written' => {
  const view = readInternalSelection(editor);

  if (!view || view.cellEntries.length <= 1) return 'unhandled';
  if (!isRectangularTableSelection(view)) return 'rejected';
  const tsv = editor.read((state) =>
    serializeTabSeparated(
      extractTableTextGrid(view.table, state.nodes.isContent, view.bounds)
    )
  );

  try {
    editor.api.dom.clipboard.writeSlice(data, {
      formats: { 'text/plain': tsv },
      slice: editor.read.slice.export(),
    });
  } catch {
    return 'rejected';
  }

  return 'written';
};

const getTableAnchorPoint = (
  view: TableSelectionView,
  anchor: TableSelectionView['anchor'],
  edge: 'end' | 'start' = 'start'
) => {
  const [text, path] =
    edge === 'end'
      ? NodeApi.last(anchor.cell, [])
      : NodeApi.first(anchor.cell, []);

  return TextApi.isText(text)
    ? {
        offset: edge === 'end' ? text.text.length : 0,
        path: view.tablePath.concat(anchor.path, path),
        ...(view.root === undefined ? {} : { root: view.root }),
      }
    : undefined;
};

const pickVerticalTargetByCaretX = (
  editor: Editor,
  view: TableSelectionView,
  anchor: TableSelectionView['anchor'],
  reverse: boolean,
  caretX: number | undefined
): TableSelectionView['anchor'] | null | undefined => {
  if (caretX === undefined || anchor.colSpan <= 1) {
    return getTableSelectionNeighbor(
      view.context,
      anchor,
      reverse ? 'above' : 'below'
    );
  }

  const targetRow = reverse ? anchor.row - 1 : anchor.row + anchor.rowSpan;

  if (targetRow < 0 || targetRow >= view.grid.height) return undefined;

  const seen = new Set<TableSelectionView['anchor']>();
  const candidates: Array<TableSelectionView['anchor']> = [];

  for (let { col } = anchor; col < anchor.col + anchor.colSpan; col++) {
    const slot = view.grid.slots[targetRow]?.[col];

    if (slot && !seen.has(slot)) {
      seen.add(slot);
      candidates.push(slot);
    }
  }

  if (candidates.length <= 1) {
    return (
      candidates[0] ??
      getTableSelectionNeighbor(
        view.context,
        anchor,
        reverse ? 'above' : 'below'
      )
    );
  }

  let best: TableSelectionView['anchor'] | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const domNode = editor.api.dom.resolveDOMNode(candidate.cell);
    const rect = domNode?.getBoundingClientRect?.();

    if (!rect || rect.width <= 0) continue;
    const distance =
      caretX < rect.left
        ? rect.left - caretX
        : caretX > rect.right
          ? caretX - rect.right
          : 0;

    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
      if (distance === 0) break;
    }
  }

  return (
    best ??
    getTableSelectionNeighbor(view.context, anchor, reverse ? 'above' : 'below')
  );
};

const findOutsideTablePoint = (
  tx: Pick<EditorCoreUpdateTransaction, 'points'>,
  view: TableSelectionView,
  reverse: boolean
) =>
  reverse ? tx.points.before(view.tableKey) : tx.points.after(view.tableKey);

const moveTableSelection = (
  editor: Editor,
  {
    at,
    caretX,
    edge,
    fromOneCell,
    reverse,
  }: {
    at?: Parameters<typeof readTableSelection>[1]['at'];
    caretX?: number;
    edge?: 'bottom' | 'left' | 'right' | 'top';
    fromOneCell?: boolean;
    reverse?: boolean;
  } = {}
) => {
  let handled = false;

  editor.update((tx) => {
    const view = readTableSelection(tx, {
      at,
      cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
      tableType: editor.plugin(BaseTablePlugin).schema.type,
    });

    if (!view) return;
    if (edge) {
      if (view.anchors.length <= (fromOneCell ? 0 : 1)) return;
      const expansion = getTableSelectionExpansion(view, edge);

      if (!expansion) return;
      const anchor = getTableAnchorPoint(view, expansion.anchor);
      const focus = getTableAnchorPoint(view, expansion.focus);

      if (!anchor || !focus) return;
      const range = { anchor, focus };
      const expanded = readTableSelection(tx, {
        at: range,
        cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
        tableType: editor.plugin(BaseTablePlugin).schema.type,
      });

      tx.selection.set(
        (expanded && createTableNodeSelection(expanded)) ?? range
      );
      handled = true;
      return;
    }

    const target = pickVerticalTargetByCaretX(
      editor,
      view,
      view.anchor,
      Boolean(reverse),
      caretX
    );

    if (target) {
      const point = getTableAnchorPoint(view, target);

      if (point) {
        tx.selection.set(point);
        handled = true;
      }
      return;
    }

    const point = findOutsideTablePoint(tx, view, Boolean(reverse));

    if (!point) return;

    tx.selection.set({ anchor: point, focus: point });
    handled = true;
  });

  return handled;
};

const selectAllTable = (editor: Editor) => {
  let handled = false;

  editor.update((tx) => {
    const selection = tx.selection();
    const currentView = readTableSelection(tx, {
      cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
      tableType: editor.plugin(BaseTablePlugin).schema.type,
    });
    const tablePath =
      currentView?.tablePath ?? tx.nodes.above({ type: BaseTablePlugin })?.[1];

    if (!tablePath) return;

    if (
      currentView &&
      !currentView.selectsCells &&
      currentView.anchors.length === 1 &&
      selection &&
      RangeApi.isRange(selection)
    ) {
      const cellPath = currentView.tablePath.concat(currentView.anchor.path);
      const cellRange = tx.ranges.get(cellPath);

      if (cellRange && !RangeApi.isCollapsed(cellRange)) {
        const [selStart, selEnd] = RangeApi.edges(selection);
        const [cellStart, cellEnd] = RangeApi.edges(cellRange);

        if (
          !PointApi.equals(selStart, cellStart) ||
          !PointApi.equals(selEnd, cellEnd)
        ) {
          tx.selection.set(cellRange);
          handled = true;
          return;
        }
      }
    }

    const range = tx.ranges.get(tablePath);

    if (!range) return;
    const allCellsSelected =
      !!currentView &&
      (SelectionApi.isNode(currentView.selection) ||
        SelectionApi.isGrid(currentView.selection)) &&
      currentView.anchors.length === currentView.context.grid.anchors.length;

    if ((selection && RangeApi.equals(selection, range)) || allCellsSelected) {
      const outerTable = tx.nodes.above({
        at: tablePath,
        type: BaseTablePlugin,
      });

      if (outerTable) {
        handled = tx.plugin(BaseTablePlugin).select({
          at: outerTable[1],
          scope: 'table',
        });
        return;
      }

      const documentRange = tx.ranges.get([]);

      if (documentRange) {
        tx.selection.set(documentRange);
        handled = true;
      }
      return;
    }

    handled = tx.plugin(BaseTablePlugin).select({
      at: tablePath,
      scope: 'table',
    });
  });

  return handled;
};

const tabTable = (editor: Editor, reverse = false) =>
  editor.update((tx) => {
    const view = readTableSelection(tx, {
      cellTypes: [editor.plugin(BaseTableCellPlugin).schema.type],
      tableType: editor.plugin(BaseTablePlugin).schema.type,
    });

    if (view && (view.anchors.length > 1 || view.selectsCells)) {
      const target = getTableSelectionNeighbor(
        view.context,
        view.anchor,
        reverse ? 'previous' : 'next'
      );

      if (target) {
        const point = getTableAnchorPoint(
          view,
          target,
          reverse ? 'end' : 'start'
        );

        if (point) tx.selection.set(point);

        return true;
      }
      if (reverse) {
        const point = getTableAnchorPoint(view, view.anchor, 'start');

        if (point) tx.selection.set(point);

        return true;
      }

      const inserted = tx.plugin(BaseTablePlugin).insertRow({
        at: view.tablePath.concat(view.anchor.path),
        select: true,
      });

      if (!inserted) {
        const point = getTableAnchorPoint(view, view.anchor, 'end');

        if (point) tx.selection.set(point);
      }

      return true;
    }
    const cell = tx.nodes.find({
      match: (node) =>
        ElementApi.isElement(node) &&
        node.type === editor.plugin(BaseTableCellPlugin).schema.type,
    });

    if (!cell || !view) return false;
    const anchor = view.context.anchorAtPath(cell[1]);
    const target =
      anchor &&
      getTableSelectionNeighbor(
        view.context,
        anchor,
        reverse ? 'previous' : 'next'
      );
    const targetEntry = target && view.context.entryAt(target.row, target.col);

    if (targetEntry) {
      const point = reverse
        ? tx.points.end(targetEntry[1])
        : tx.points.start(targetEntry[1]);

      if (point) tx.selection.set(point);

      return true;
    }
    if (reverse) return false;

    return tx.plugin(BaseTablePlugin).insertRow({
      at: cell[1],
      select: true,
    });
  });

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

type AppliedTableSelectionAttrs = Readonly<{
  blockSelected?: boolean;
  caretColor?: boolean;
  cellSelected?: boolean;
  edges?: string;
  expandedSelection?: boolean;
  multiRowSelection?: boolean;
  rowSelected?: boolean;
}>;

const resolveTableDomNode = (
  editor: Editor,
  editable: HTMLElement | null,
  nodeKey: NodeKey
): HTMLElement | null => {
  const resolved = editor.api.dom.resolveDOMNode(nodeKey);

  if (!resolved) return null;

  return !editable || editable.contains(resolved) ? resolved : null;
};

const syncBooleanDataAttr = (
  element: HTMLElement,
  attr: string,
  prev: boolean | undefined,
  next: boolean | undefined
) => {
  if (Boolean(prev) === Boolean(next)) return;
  if (next) element.setAttribute(attr, 'true');
  else element.removeAttribute(attr);
};

const syncAppliedTableAttrs = (
  element: HTMLElement,
  prev: AppliedTableSelectionAttrs | undefined,
  next: AppliedTableSelectionAttrs | undefined
) => {
  syncBooleanDataAttr(
    element,
    'data-table-cell-selected',
    prev?.cellSelected,
    next?.cellSelected
  );
  if (prev?.edges !== next?.edges) {
    if (next?.edges) {
      element.setAttribute('data-table-cell-selection-edges', next.edges);
    } else {
      element.removeAttribute('data-table-cell-selection-edges');
    }
  }
  if (Boolean(prev?.caretColor) !== Boolean(next?.caretColor)) {
    if (next?.caretColor) {
      element.style.caretColor = 'transparent';
    } else {
      element.style.removeProperty('caret-color');
    }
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
};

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

function TableSelectionAttributesSync({
  editableRef,
}: Readonly<{ editableRef: React.RefObject<HTMLDivElement | null> }>) {
  const view = useEditorContext();
  const appliedRef = React.useRef<Map<HTMLElement, AppliedTableSelectionAttrs>>(
    new Map()
  );
  const missingDomRef = React.useRef(false);
  const activeTableElRef = React.useRef<HTMLElement | null>(null);
  const pendingPostCommitSyncRef = React.useRef(false);
  const syncObserverRef = React.useRef<() => void>(() => {});

  const clearApplied = React.useCallback(() => {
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

  const syncSelectionAttributes = React.useCallback((): boolean => {
    const selection = view.read.selection();

    if (
      !selection ||
      (RangeApi.isRange(selection) && RangeApi.isCollapsed(selection))
    ) {
      if (appliedRef.current.size > 0 || missingDomRef.current) {
        clearApplied();
      }

      return false;
    }

    const tableView = readInternalSelection(view);

    if (!tableView?.selectsCells) {
      if (appliedRef.current.size > 0 || missingDomRef.current) {
        clearApplied();
      }

      return false;
    }

    const editable = editableRef.current;
    const isTableBlockSelection =
      SelectionApi.isNode(tableView.selection) &&
      tableView.selection.paths.every((selectedPath) =>
        PathApi.equals(selectedPath, tableView.tablePath)
      );
    const selectedAnchors = tableView.complete
      ? null
      : new Set(tableView.anchors);
    const hasEdge = (
      anchor: (typeof tableView.anchors)[number],
      side: 'bottom' | 'end' | 'start' | 'top'
    ) => {
      if (tableView.complete) {
        if (side === 'top') return anchor.row === tableView.bounds.minRow;
        if (side === 'bottom') {
          return anchor.row + anchor.rowSpan - 1 === tableView.bounds.maxRow;
        }
        if (side === 'start') return anchor.col === tableView.bounds.minCol;

        return anchor.col + anchor.colSpan - 1 === tableView.bounds.maxCol;
      }

      if (side === 'top' || side === 'bottom') {
        const neighborRow =
          side === 'top' ? anchor.row - 1 : anchor.row + anchor.rowSpan;

        for (let { col } = anchor; col < anchor.col + anchor.colSpan; col++) {
          const neighbor =
            neighborRow >= 0 && neighborRow < tableView.grid.height
              ? tableView.context.anchorAt(neighborRow, col)
              : null;

          if (!neighbor || !selectedAnchors?.has(neighbor)) return true;
        }

        return false;
      }

      const neighborCol =
        side === 'start' ? anchor.col - 1 : anchor.col + anchor.colSpan;

      for (let { row } = anchor; row < anchor.row + anchor.rowSpan; row++) {
        const neighbor =
          neighborCol >= 0 && neighborCol < tableView.grid.width
            ? tableView.context.anchorAt(row, neighborCol)
            : null;

        if (!neighbor || !selectedAnchors?.has(neighbor)) return true;
      }

      return false;
    };

    const tableEl = resolveTableDomNode(view, editable, tableView.tableKey);
    const htmlTable =
      tableEl instanceof HTMLTableElement
        ? tableEl
        : (tableEl?.querySelector<HTMLTableElement>('table') ?? null);
    const tableRows =
      !tableView.grid.hasSpans &&
      htmlTable !== null &&
      htmlTable.rows.length === tableView.grid.height
        ? htmlTable.rows
        : null;
    const expectedWidth = tableView.grid.width;

    const nextApplied = new Map<HTMLElement, AppliedTableSelectionAttrs>();
    let missingDom = false;
    const { anchors, cellKeys } = tableView;

    for (let index = 0; index < anchors.length; index += 1) {
      const cellAnchor = anchors[index];
      const cellKey = cellKeys[index];
      let cellEl: HTMLElement | null = null;

      if (tableRows) {
        const tr = tableRows[cellAnchor.row];

        if (tr && tr.cells.length === expectedWidth) {
          const candidate = tr.cells[cellAnchor.col];

          if (
            candidate &&
            candidate.getAttribute('data-editor-node-key') === cellKey
          ) {
            cellEl = candidate;
          }
        }
      }
      if (!cellEl) {
        cellEl = resolveTableDomNode(view, editable, cellKey);
      }

      if (!cellEl) {
        missingDom = true;
        continue;
      }

      let edges: string | undefined;

      if (!isTableBlockSelection) {
        const mask =
          (hasEdge(cellAnchor, 'top') ? 1 : 0) |
          (hasEdge(cellAnchor, 'bottom') ? 2 : 0) |
          (hasEdge(cellAnchor, 'start') ? 4 : 0) |
          (hasEdge(cellAnchor, 'end') ? 8 : 0);

        edges = EDGE_ATTR_BY_MASK[mask];
      }

      nextApplied.set(cellEl, {
        cellSelected: true,
        ...(edges ? { edges } : {}),
      });
    }

    const hasExpandedCellSelection = anchors.length > 1;
    const hasMultiRowSelection =
      !isTableBlockSelection &&
      tableView.complete &&
      hasExpandedCellSelection &&
      tableView.bounds.maxRow > tableView.bounds.minRow;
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
      if (caretTarget && caretTarget !== tableEl) {
        nextApplied.set(caretTarget, { caretColor: true });
      }
    } else {
      missingDom = true;
    }

    if (
      !isTableBlockSelection &&
      tableView.complete &&
      tableView.bounds.minRow === tableView.bounds.maxRow &&
      tableView.bounds.minCol === 0 &&
      tableView.bounds.maxCol === tableView.grid.width - 1
    ) {
      const rowNode = tableView.table.children[tableView.bounds.minRow];
      const rowKey = rowNode ? view.key(rowNode) : null;
      let rowEl: HTMLElement | null = null;

      if (rowKey && tableRows) {
        const candidate = tableRows[tableView.bounds.minRow];

        if (
          candidate &&
          candidate.getAttribute('data-editor-node-key') === rowKey
        ) {
          rowEl = candidate;
        }
      }

      if (!rowEl && rowNode && rowKey) {
        rowEl = resolveTableDomNode(view, editable, rowKey);
      }

      if (rowEl) {
        nextApplied.set(rowEl, { rowSelected: true });
      } else {
        missingDom = true;
      }
    }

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
  }, [clearApplied, editableRef, view]);

  useIsomorphicLayoutEffect(() => {
    let disposed = false;
    let pendingResync = false;
    let domObserver: MutationObserver | null = null;
    let observedTable: HTMLElement | null = null;
    let observedParent: HTMLElement | null = null;
    let observedFallbackRoot: HTMLDivElement | null = null;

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
      const editable = editableRef.current;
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
      domObserver ??= new MutationObserver(() => {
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
        for (const element of appliedRef.current.keys()) {
          if (!element.isConnected) {
            syncSelectionAttributes();
            return;
          }
        }
      });

      if (targetTable) {
        domObserver.observe(targetTable, { childList: true, subtree: true });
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

    let pendingAfterCommit = false;
    let pendingStructureOrProps = false;

    const stopCommit = view.subscribeCommit((commit) => {
      if (
        !pendingAfterCommit &&
        appliedRef.current.size === 0 &&
        !missingDomRef.current &&
        !commit.selectionChanged &&
        !commit.changed.hasAny('selection')
      ) {
        return;
      }
      if (commit.changed.has('structure') || commit.changed.has('properties')) {
        pendingStructureOrProps = true;
      }
      if (pendingAfterCommit) return;
      pendingAfterCommit = true;
      scheduleAfterCommitNotification(view, () => {
        pendingAfterCommit = false;
        const hadStructureOrProps = pendingStructureOrProps;

        pendingStructureOrProps = false;
        if (disposed) return;

        const missingDom = syncSelectionAttributes();

        if (
          missingDom ||
          (appliedRef.current.size > 0 && hadStructureOrProps)
        ) {
          pendingPostCommitSyncRef.current = true;
          scheduleResync();
        }
      });
    });
    const stopScope = subscribeEditorDOMScope(view, () => {
      if (
        appliedRef.current.size > 0 ||
        missingDomRef.current ||
        view.read.selection() !== null
      ) {
        pendingPostCommitSyncRef.current = false;
        syncSelectionAttributes();
      }
    });

    return () => {
      disposed = true;
      syncObserverRef.current = () => {};
      domObserver?.disconnect();
      stopCommit();
      stopScope();
      clearApplied();
      clearTableClipboardSelectionBridge(view);
    };
  }, [clearApplied, editableRef, syncSelectionAttributes, view]);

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

  return null;
}

export const TableCellPlugin = toReactPlugin(BaseTableCellPlugin);

export const TableRowPlugin = toReactPlugin(BaseTableRowPlugin, {
  dependencies: [TableCellPlugin],
  slots: {
    afterEditable: TableSelectionAttributesSync,
  },
});

/** Enables support for tables with React-specific features. */
export const TablePlugin = toReactPlugin(BaseTablePlugin, {
  dependencies: [TableRowPlugin],
  shortcuts: {
    tab: {
      handler: ({ editor }) => tabTable(editor),
      keys: 'tab',
      priority: 10,
    },
    untab: {
      handler: ({ editor }) => tabTable(editor, true),
      keys: 'shift+tab',
      priority: 10,
    },
  },
  on: {
    copy: ({ editor, event }) => {
      if (event.defaultPrevented) {
        clearTableClipboardSelectionBridge(editor);
        return undefined;
      }
      const result = writeTableSelection(editor, event.clipboardData);

      clearTableClipboardSelectionBridge(editor);
      if (result === 'unhandled') return undefined;

      // native-override: multi-cell table selection writes TSV and slice data to clipboardData or rejects non-rectangular cell picks instead of letting the browser copy a raw DOM range
      event.preventDefault();
      return true;
    },
    cut: ({ editor, event }) => {
      if (
        event.defaultPrevented ||
        editor.read.view.isReadOnly() ||
        readShownPreview(editor) !== undefined
      ) {
        clearTableClipboardSelectionBridge(editor);
        return undefined;
      }
      const result = writeTableSelection(editor, event.clipboardData);

      clearTableClipboardSelectionBridge(editor);
      if (result === 'unhandled') return undefined;

      // native-override: multi-cell table cut owns clipboardData and model slice deletion (or rejects non-rectangular cell picks) so the browser never mutates DOM table cells
      event.preventDefault();
      if (result === 'rejected') return true;
      editor.update.slice.delete();
      return true;
    },
    mouseUp: ({ editor }) => {
      const root = editor.api.dom.resolveDocumentOrShadowRoot();

      if (!root) return undefined;
      const domSelection = getSelection(root);

      if (!domSelection || domSelection.rangeCount === 0) return undefined;

      const range = editor.api.dom.resolveRange(domSelection, {
        exactMatch: false,
      });
      const view = range && readInternalSelection(editor, range);
      const selection = view && createTableNodeSelection(view);

      if (!selection) return undefined;

      editor.update.selection.set(selection);

      return true;
    },
    keyDown: ({ editor, event, read }) => {
      if (event.defaultPrevented) return undefined;

      const eventKey = event.key;
      const isPotentialTableKey =
        !eventKey ||
        // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] Safari IME exposes composition code 229 through which when cell selection is active.
        event.which === 229 ||
        event.metaKey ||
        event.ctrlKey ||
        eventKey === 'Escape' ||
        eventKey === 'Esc' ||
        eventKey === 'Enter' ||
        eventKey === 'ArrowUp' ||
        eventKey === 'ArrowDown' ||
        eventKey === 'ArrowLeft' ||
        eventKey === 'ArrowRight' ||
        eventKey === 'Up' ||
        eventKey === 'Down' ||
        eventKey === 'Left' ||
        eventKey === 'Right';

      if (!isPotentialTableKey) return undefined;

      const selection = editor.read.selection();

      const getMoveContext = (point = selection?.anchor) => {
        if (
          !point ||
          !editor.read.selection.isWithinBlock({ type: TableCellPlugin })
        ) {
          return undefined;
        }

        const cellEntry = editor.read.nodes.above({
          at: point,
          type: TableCellPlugin,
        });
        const blockEntry = editor.read.nodes.block({ at: point });

        if (!cellEntry || !blockEntry) return undefined;

        return {
          blockPath: blockEntry[1],
          cellPath: cellEntry[1],
          point,
        };
      };
      const hasAdjacentBlock = ({
        blockPath,
        cellPath,
        reverse,
      }: NonNullable<ReturnType<typeof getMoveContext>> & {
        reverse: boolean;
      }) => {
        const adjacentBlock = reverse
          ? editor.read.nodes.previous({
              at: blockPath,
              match: (node) => editor.read.schema.isBlock(node),
            })
          : editor.read.nodes.next({
              at: blockPath,
              match: (node) => editor.read.schema.isBlock(node),
            });

        return (
          !!adjacentBlock && PathApi.isAncestor(cellPath, adjacentBlock[1])
        );
      };
      const shouldMove = ({
        blockPath,
        point,
        reverse,
      }: Pick<
        NonNullable<ReturnType<typeof getMoveContext>>,
        'blockPath' | 'point'
      > & {
        reverse: boolean;
      }) => {
        const blockRange = editor.read.ranges.get(blockPath);
        const isAtBlockEdge = reverse
          ? editor.read.points.isStart(point, blockPath)
          : editor.read.points.isEnd(point, blockPath);

        if (!blockRange) return isAtBlockEdge;

        const getRects = (
          domRange?: Pick<globalThis.Range, 'getClientRects'> | null
        ) =>
          Array.from(domRange?.getClientRects?.() ?? []).filter(
            (rect) => rect.height > 0
          );
        const caretRects = getRects(
          editor.api.dom.resolveDOMRange({ anchor: point, focus: point })
        );
        const blockRects = getRects(editor.api.dom.resolveDOMRange(blockRange));

        if (caretRects.length === 0 || blockRects.length === 0) {
          return isAtBlockEdge;
        }

        const caretRect =
          caretRects.at(-1) ?? failInvariant('Expected value to be defined');
        const boundary = reverse
          ? Math.min(...blockRects.map((rect) => rect.top))
          : Math.max(...blockRects.map((rect) => rect.bottom));

        return reverse
          ? caretRect.top <= boundary + 1
          : caretRect.bottom >= boundary - 1;
      };
      const moveLine = (reverse: boolean) => {
        if (!editor.read.selection.isCollapsed()) return false;

        const context = getMoveContext();

        if (!context) return false;
        if (hasAdjacentBlock({ ...context, reverse })) return false;
        if (!shouldMove({ ...context, reverse })) return false;

        const caretRects = Array.from(
          editor.api.dom
            .resolveDOMRange({ anchor: context.point, focus: context.point })
            ?.getClientRects?.() ?? []
        ).filter((rect) => rect.height > 0);
        const caretX = caretRects.at(-1)?.left;

        return moveTableSelection(editor, { caretX, reverse });
      };
      const isNodeRtl = (node: unknown) => {
        if (!ElementApi.isElement(node)) return false;
        const host = editor.api.dom.resolveDOMNode(node);

        return (
          !!host &&
          host.ownerDocument.defaultView?.getComputedStyle(host).direction ===
            'rtl'
        );
      };
      const tableNodeForSelection = () =>
        editor.read.nodes.above({ type: BaseTablePlugin })?.[0] ??
        read.selection()?.table[0];
      let cachedTableRtl: boolean | undefined;
      const getTableRtl = () => {
        if (cachedTableRtl === undefined) {
          cachedTableRtl = isNodeRtl(tableNodeForSelection());
        }

        return cachedTableRtl;
      };
      const getShiftEdge = (
        key: 'shift+down' | 'shift+left' | 'shift+right' | 'shift+up'
      ): 'bottom' | 'left' | 'right' | 'top' => {
        if (key === 'shift+down') return 'bottom';
        if (key === 'shift+left') return getTableRtl() ? 'right' : 'left';
        if (key === 'shift+right') return getTableRtl() ? 'left' : 'right';

        return 'top';
      };
      const shouldMoveSingleCell = (
        key: 'shift+down' | 'shift+left' | 'shift+right' | 'shift+up'
      ) => {
        const context = getMoveContext(selection?.focus);

        if (!context) return false;

        const { blockPath, cellPath, point } = context;

        if (key === 'shift+left' || key === 'shift+right') {
          const blockNode = editor.read.nodes.get(blockPath)?.[0];
          const blockRtl = isNodeRtl(blockNode);
          const checkEnd =
            (key === 'shift+right' && !blockRtl) ||
            (key === 'shift+left' && blockRtl);

          return checkEnd
            ? editor.read.points.isEnd(point, cellPath)
            : editor.read.points.isStart(point, cellPath);
        }

        const reverse = key === 'shift+up';

        if (hasAdjacentBlock({ blockPath, cellPath, point, reverse })) {
          return false;
        }

        return shouldMove({ blockPath, point, reverse });
      };

      const selectedNodes = editor.read.selection.nodes();
      const cellType = editor.plugin(BaseTableCellPlugin).schema.type;
      const hasSelectedCells =
        selectedNodes.length > 0 &&
        selectedNodes.every(
          ([node]) => ElementApi.isElement(node) && node.type === cellType
        );

      const isReadOnlyView =
        editor.read.view.isBlocksReadOnly() ||
        readShownPreview(editor) !== undefined;

      if (
        !isReadOnlyView &&
        // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] Safari IME exposes composition code 229 through which when cell selection is active.
        event.which === 229 &&
        (hasSelectedCells || (read.selection()?.cells.length ?? 0) > 1)
      ) {
        if (hasSelectedCells) {
          const endCellPath = selectedNodes.at(-1)?.[1];
          const point = endCellPath && editor.read.points.end(endCellPath);

          if (point) editor.update.selection.set(point);
        } else {
          editor.update.selection.collapse({ edge: 'end' });
        }

        return false;
      }

      if (isComposingKeyEvent(event, editor)) {
        return undefined;
      }

      const isCopyShortcut = isHotkey('mod+c', event);
      const isCutShortcut = isHotkey('mod+x', event);

      if (isCopyShortcut || (isCutShortcut && !isReadOnlyView)) {
        bridgeTableClipboardSelection(editor);

        return undefined;
      }

      if (isReadOnlyView) return undefined;

      const isPlainKey =
        !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

      if (
        hasSelectedCells &&
        isPlainKey &&
        (event.key === 'Escape' || event.key === 'Enter')
      ) {
        const view = readInternalSelection(editor);
        const point =
          view &&
          getTableAnchorPoint(
            view,
            event.key === 'Escape' ? view.focus : view.anchor,
            'end'
          );

        if (point) {
          editor.update.selection.set(point);
          // native-override: Escape and Enter exit cell NodeSelection into a cell caret instead of triggering native newline, cell deletion, or outer Escape handlers
          event.preventDefault();
          event.stopPropagation();

          return true;
        }
      }

      const isMoveUp = isHotkey('up', event);
      const isMoveDown = isHotkey('down', event);

      if (hasSelectedCells && (isMoveUp || isMoveDown)) {
        const reverse = isMoveUp;
        let moved = false;

        editor.update((tx) => {
          const view = readTableSelection(tx, {
            cellTypes: [cellType],
            tableType: editor.plugin(BaseTablePlugin).schema.type,
          });

          if (!view) return;
          const targetRow = reverse
            ? view.bounds.minRow - 1
            : view.bounds.maxRow + 1;
          const neighbor =
            targetRow >= 0 && targetRow < view.grid.height
              ? view.grid.slots[targetRow]?.[view.anchor.col]
              : undefined;

          if (neighbor) {
            const point = getTableAnchorPoint(
              view,
              neighbor,
              reverse ? 'end' : 'start'
            );

            if (point) {
              tx.selection.set(point);
              moved = true;
            }
            return;
          }

          const outside = findOutsideTablePoint(tx, view, reverse);

          if (outside) {
            tx.selection.set({ anchor: outside, focus: outside });
            moved = true;
            return;
          }

          const boundaryAnchor = reverse
            ? view.anchors[0]
            : view.anchors.at(-1);
          const fallback =
            boundaryAnchor &&
            getTableAnchorPoint(
              view,
              boundaryAnchor,
              reverse ? 'start' : 'end'
            );

          if (fallback) {
            tx.selection.set(fallback);
            moved = true;
          }
        });
        if (moved) {
          // native-override: cell NodeSelection has no native DOM caret, so vertical arrows move to the adjacent row, exit the table, or collapse without browser scrolling
          event.preventDefault();
          event.stopPropagation();

          return true;
        }
      }

      const isMoveLeft = isHotkey('left', event);
      const isMoveRight = isHotkey('right', event);

      if (hasSelectedCells && (isMoveLeft || isMoveRight)) {
        const toStart = getTableRtl() ? isMoveRight : isMoveLeft;
        const cellPath = (
          toStart ? selectedNodes[0] : selectedNodes.at(-1)
        )?.[1];
        const point =
          cellPath &&
          (toStart
            ? editor.read.points.start(cellPath)
            : editor.read.points.end(cellPath));

        if (point) {
          editor.update.selection.set(point);
          // native-override: cell NodeSelection has no native DOM caret, so Left and Right collapse to the logical selection edge without browser scrolling
          event.preventDefault();
          event.stopPropagation();

          return true;
        }
      }

      const extended = {
        'shift+down': isHotkey('shift+down', event),
        'shift+left': isHotkey('shift+left', event),
        'shift+right': isHotkey('shift+right', event),
        'shift+up': isHotkey('shift+up', event),
      };

      for (const key of Object.keys(extended) as Array<keyof typeof extended>) {
        if (!extended[key]) continue;

        const reverse = key === 'shift+up';
        const edge = getShiftEdge(key);
        const handled =
          moveTableSelection(editor, { edge, reverse }) ||
          (shouldMoveSingleCell(key) &&
            moveTableSelection(editor, {
              at: selection ?? failInvariant('Expected value to be defined'),
              edge,
              fromOneCell: true,
              reverse,
            }));

        if (handled) {
          // native-override: Shift+Arrow crossed a cell boundary into rectangular cell NodeSelection so the browser must not extend a broken cross-cell text range
          event.preventDefault();
          event.stopPropagation();

          return true;
        }
      }

      const isApple = usesAppleDOMHotkeys(event);
      const handled =
        isMoveUp || (isApple && isHotkey('opt+up', event))
          ? moveLine(true)
          : isMoveDown || (isApple && isHotkey('opt+down', event))
            ? moveLine(false)
            : isHotkey('mod+a', event)
              ? selectAllTable(editor)
              : false;

      if (handled) {
        // native-override: vertical cell-exit navigation and staged cell-to-table Mod+A select-all own model selection instead of browser caret jump or whole-document select
        event.preventDefault();
        event.stopPropagation();

        return true;
      }

      return undefined;
    },
  },
});
