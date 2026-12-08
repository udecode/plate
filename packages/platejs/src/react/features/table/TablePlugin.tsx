import {
  type Descendant,
  ElementApi,
  type NodeDecoration,
  type NodeKey,
  NodeApi,
  PathApi,
  PointApi,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../../../core';
import { isComposingKeyEvent } from '../../../dom';
import {
  clearEditableDOMSelection,
  getSelection,
  isHotkey,
  readDOMSelectionRange,
  usesAppleDOMHotkeys,
  writeEditableDOMSelection,
} from '../../../dom/plite-dom.internal';
import { readComposedSelectionRange, readShownPreview } from '../../../facade';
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
  tx: {
    children: () => readonly Descendant[];
    root: (name: string) => readonly Descendant[];
  },
  view: TableSelectionView,
  reverse: boolean
) => {
  const rootNode = {
    children: view.root === undefined ? tx.children() : tx.root(view.root),
    type: '__table_root__',
  };
  const texts = [...NodeApi.texts(rootNode)];
  const nextTablePath = PathApi.next(view.tablePath);
  const text = reverse
    ? texts.reverse().find(([, path]) => PathApi.isBefore(path, view.tablePath))
    : texts.find(([, path]) => !PathApi.isBefore(path, nextTablePath));

  if (!text) return undefined;

  return {
    offset: reverse ? text[0].text.length : 0,
    path: text[1],
    ...(view.root === undefined ? {} : { root: view.root }),
  };
};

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

export const TableCellPlugin = toReactPlugin(BaseTableCellPlugin);

export const TableRowPlugin = toReactPlugin(BaseTableRowPlugin, {
  dependencies: [TableCellPlugin],
});

const EMPTY_TABLE_DECORATIONS: readonly NodeDecoration[] = Object.freeze([]);

const readActiveTableSelectionKey = (editor: Editor): NodeKey | null => {
  const selection = editor.read.selection();

  if (
    !selection ||
    (RangeApi.isRange(selection) && RangeApi.isCollapsed(selection))
  ) {
    return null;
  }
  const view = readInternalSelection(editor);

  return view?.selectsCells ? view.tableKey : null;
};

/** Enables support for tables with React-specific features. */
export const TablePlugin = toReactPlugin(BaseTablePlugin, {
  decorate: {
    observe: ({ editor, refresh }) => {
      let previousTableKey = readActiveTableSelectionKey(editor);

      refresh({
        nodeKeys: previousTableKey ? [previousTableKey] : [],
      });

      const sync = () => {
        const nextTableKey = readActiveTableSelectionKey(editor);
        const touched = new Set<NodeKey>();

        if (previousTableKey) touched.add(previousTableKey);
        if (nextTableKey) touched.add(nextTableKey);

        previousTableKey = nextTableKey;
        if (touched.size > 0) {
          refresh({ nodeKeys: [...touched] });
        }
      };

      const stop = editor.subscribeCommit((commit) => {
        if (
          !commit.selectionChanged &&
          !commit.changed.hasAny('selection') &&
          !(previousTableKey && commit.changed.hasAny('structure'))
        ) {
          return;
        }
        sync();
      });

      return () => {
        stop();
        clearTableClipboardSelectionBridge(editor);
      };
    },
    read: ({ editor, entry: [node, path] }) => {
      const tableType = editor.plugin(BaseTablePlugin).schema.type;

      if (!ElementApi.isElement(node) || node.type !== tableType) {
        return EMPTY_TABLE_DECORATIONS;
      }
      const selection = editor.read.selection();

      if (
        !selection ||
        (RangeApi.isRange(selection) && RangeApi.isCollapsed(selection))
      ) {
        return EMPTY_TABLE_DECORATIONS;
      }

      const view = readInternalSelection(editor);

      if (!view?.selectsCells || !PathApi.equals(view.tablePath, path)) {
        return EMPTY_TABLE_DECORATIONS;
      }

      const isTableBlockSelection =
        SelectionApi.isNode(view.selection) &&
        view.selection.paths.every((selectedPath) =>
          PathApi.equals(selectedPath, view.tablePath)
        );
      const anchorPath = view.tablePath.concat(view.anchor.path);
      const selectedAnchors = view.complete ? null : new Set(view.anchors);
      const hasEdge = (
        anchor: (typeof view.anchors)[number],
        side: 'bottom' | 'end' | 'start' | 'top'
      ) => {
        if (view.complete) {
          if (side === 'top') return anchor.row === view.bounds.minRow;
          if (side === 'bottom') {
            return anchor.row + anchor.rowSpan - 1 === view.bounds.maxRow;
          }
          if (side === 'start') return anchor.col === view.bounds.minCol;

          return anchor.col + anchor.colSpan - 1 === view.bounds.maxCol;
        }

        if (side === 'top' || side === 'bottom') {
          const neighborRow =
            side === 'top' ? anchor.row - 1 : anchor.row + anchor.rowSpan;

          for (let { col } = anchor; col < anchor.col + anchor.colSpan; col++) {
            const neighbor =
              neighborRow >= 0 && neighborRow < view.grid.height
                ? view.grid.slots[neighborRow]?.[col]
                : null;

            if (!neighbor || !selectedAnchors?.has(neighbor)) return true;
          }

          return false;
        }

        const neighborCol =
          side === 'start' ? anchor.col - 1 : anchor.col + anchor.colSpan;

        for (let { row } = anchor; row < anchor.row + anchor.rowSpan; row++) {
          const neighbor =
            neighborCol >= 0 && neighborCol < view.grid.width
              ? view.grid.slots[row]?.[neighborCol]
              : null;

          if (!neighbor || !selectedAnchors?.has(neighbor)) return true;
        }

        return false;
      };

      const decorations: NodeDecoration[] = view.cellEntries.map(
        ([, cellPath], index): NodeDecoration => {
          const isAnchor = PathApi.equals(cellPath, anchorPath);
          const cellAnchor = view.anchors[index];
          let edges = '';

          if (!isTableBlockSelection && cellAnchor) {
            const parts: string[] = [];

            if (hasEdge(cellAnchor, 'top')) parts.push('top');
            if (hasEdge(cellAnchor, 'bottom')) parts.push('bottom');
            if (hasEdge(cellAnchor, 'start')) parts.push('start');
            if (hasEdge(cellAnchor, 'end')) parts.push('end');
            edges = parts.join(' ');
          }

          return {
            at: cellPath,
            attributes: {
              'data-table-cell-selected': 'true',
              ...(edges ? { 'data-table-cell-selection-edges': edges } : {}),
              ...(isAnchor ? { style: { caretColor: 'transparent' } } : {}),
            },
            key: `table-cell-selected:${cellPath.join(',')}`,
            kind: 'node',
            ...(view.root === undefined ? {} : { root: view.root }),
          };
        }
      );

      const hasExpandedCellSelection = view.cellEntries.length > 1;
      const hasMultiRowSelection =
        !isTableBlockSelection &&
        view.complete &&
        hasExpandedCellSelection &&
        view.bounds.maxRow > view.bounds.minRow;

      if (
        isTableBlockSelection ||
        hasExpandedCellSelection ||
        hasMultiRowSelection
      ) {
        decorations.push({
          at: view.tablePath,
          attributes: {
            ...(isTableBlockSelection
              ? { 'data-table-block-selected': 'true' }
              : {}),
            ...(hasExpandedCellSelection
              ? { 'data-table-expanded-selection': 'true' }
              : {}),
            ...(hasMultiRowSelection
              ? { 'data-multi-row-selection': 'true' }
              : {}),
          },
          key: `table-selection-state:${view.tablePath.join(',')}`,
          kind: 'node',
          ...(view.root === undefined ? {} : { root: view.root }),
        });
      }

      if (
        !isTableBlockSelection &&
        view.complete &&
        view.bounds.minRow === view.bounds.maxRow &&
        view.bounds.minCol === 0 &&
        view.bounds.maxCol === view.grid.width - 1
      ) {
        const rowPath = [...view.tablePath, view.bounds.minRow];

        decorations.push({
          at: rowPath,
          attributes: {
            'data-table-row-selected': 'true',
          },
          key: `table-row-selected:${rowPath.join(',')}`,
          kind: 'node',
          ...(view.root === undefined ? {} : { root: view.root }),
        });
      }

      return decorations;
    },
    static: false,
  },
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

      if (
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

      if (
        isCopyShortcut ||
        (isCutShortcut &&
          !editor.read.view.isReadOnly() &&
          readShownPreview(editor) === undefined)
      ) {
        bridgeTableClipboardSelection(editor);

        return undefined;
      }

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
