import {
  domEventFacet,
  type Editor,
  InsertText,
  isElementNode,
  keymap,
  nodeGet,
  type Path,
  pathCompare,
  pathEquals,
  pointsEnd,
  pointsStart,
  provide,
  resolveDOMNode,
  selectionGet,
  slotFacet,
} from '../../../core';
import { usesAppleDOMHotkeys } from '../../../dom';
import { writeDOMSelectionRange } from '../../../dom/selection-writes';
import {
  TableCellPlugin,
  TablePlugin as CoreTablePlugin,
  TableRowPlugin as CoreTableRowPlugin,
  type TableElement,
  tablePasteCells,
} from '../../../features/table';
import { withReactExtensions } from '../../../react/react-facets';
import { tableViewFeature } from '../../../react/table-view-feature';
import { provideViewFeature } from '../../../react/view-features';
import {
  buildGridSelection,
  clearNativeSelectionPreservingFocus,
  expandRectangularCellPaths,
  getEditorEditable,
  isRtlDomElement,
  readActiveTableSelection,
  readAuthoredViewState,
  resolveSelectionAnchorFocusPaths,
} from './dom-utils';
import {
  isImeProcessKey,
  navigateTable,
  selectAllInTable,
  writeSelectedCells,
} from './navigate';
import { TableSelectionAttributesSync } from './selection-sync';

function handleShiftArrowGridSelection(
  editor: Editor,
  key: 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp'
): boolean {
  const sel = selectionGet(editor);
  const dr = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
  const dc = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  let ctx: {
    readonly anchorCell: readonly [number, number];
    readonly focusCell: readonly [number, number];
    readonly root?: string;
    readonly tableNode: TableElement;
    readonly tablePath: Path;
  } | null = null;

  if (sel?.kind === 'grid') {
    const node = nodeGet(editor, sel.tablePath, sel.root);
    if (isElementNode(node) && node.type === 'table' && node.children.length) {
      ctx = {
        anchorCell: sel.anchorCell,
        focusCell: sel.focusCell,
        root: sel.root,
        tableNode: node as TableElement,
        tablePath: sel.tablePath,
      };
    }
  } else if (sel?.kind === 'text' || sel?.kind === 'node') {
    const tableSel = readActiveTableSelection(editor);
    const isWholeTable =
      sel.kind === 'node' &&
      tableSel !== null &&
      sel.paths.some((p) => pathEquals(p, tableSel.table[1]));
    if (tableSel && !isWholeTable && tableSel.table[0].children.length) {
      const [tableNode, tablePath] = tableSel.table;
      const depth = tablePath.length;
      if (sel.kind === 'node' || tableSel.cells.length > 1) {
        const pair = resolveSelectionAnchorFocusPaths(editor, tableSel);
        if (
          pair &&
          pair[0].length >= depth + 2 &&
          pair[1].length >= depth + 2
        ) {
          ctx = {
            anchorCell: [pair[0][depth], pair[0][depth + 1]],
            focusCell: [pair[1][depth], pair[1][depth + 1]],
            root: tableSel.root,
            tableNode,
            tablePath,
          };
        }
      } else if (sel.kind === 'text' && tableSel.cells.length === 1) {
        const onlyCellPath = tableSel.cells[0]?.[1];
        const rowIdx = onlyCellPath?.[depth];
        const colIdx = onlyCellPath?.[depth + 1];
        if (onlyCellPath && rowIdx !== undefined && colIdx !== undefined) {
          const boundaryPt =
            key === 'ArrowRight' || key === 'ArrowDown'
              ? pointsEnd(editor, onlyCellPath, tableSel.root)
              : pointsStart(editor, onlyCellPath, tableSel.root);
          const targetRow = tableNode.children[rowIdx + dr];
          if (
            boundaryPt &&
            boundaryPt.offset === sel.focus.offset &&
            pathEquals(boundaryPt.path, sel.focus.path) &&
            isElementNode(targetRow) &&
            colIdx + dc >= 0 &&
            colIdx + dc < targetRow.children.length
          ) {
            ctx = {
              anchorCell: [rowIdx, colIdx],
              focusCell: [rowIdx, colIdx],
              root: tableSel.root,
              tableNode,
              tablePath,
            };
          }
        }
      }
    }
  }
  if (!ctx) return false;

  const { anchorCell, focusCell, root, tableNode, tablePath } = ctx;
  const nextRow = Math.max(
    0,
    Math.min(tableNode.children.length - 1, focusCell[0] + dr)
  );
  const targetRow = tableNode.children[nextRow];
  if (!isElementNode(targetRow) || !targetRow.children.length) return false;
  const nextCol = Math.max(
    0,
    Math.min(targetRow.children.length - 1, focusCell[1] + dc)
  );
  if (nextRow !== focusCell[0] || nextCol !== focusCell[1]) {
    const paths = expandRectangularCellPaths(
      tableNode,
      tablePath,
      anchorCell[0],
      anchorCell[1],
      nextRow,
      nextCol
    );
    if (paths.length) {
      editor.tx(
        (tx) =>
          tx.setSelection(
            buildGridSelection(
              tablePath,
              paths,
              [...tablePath, anchorCell[0], anchorCell[1]],
              [...tablePath, nextRow, nextCol],
              root
            )
          ),
        { origin: 'table:selection', save: false }
      );
      clearNativeSelectionPreservingFocus(getEditorEditable(editor));
    }
  }
  return true;
}

function prepareSyntheticCopyRange(editor: Editor): void {
  const selected = readActiveTableSelection(editor);
  if (!selected?.rectangular || selected.cells.length <= 1) return;
  const editable = getEditorEditable(editor);
  const doc = editable?.ownerDocument ?? null;
  const winSel = doc?.defaultView?.getSelection?.() ?? null;
  if (
    !editable ||
    !doc ||
    !editable.contains(doc.activeElement) ||
    !winSel?.isCollapsed
  ) {
    return;
  }
  const gridPaths = selected.cells.map(([, p]) => p).sort(pathCompare);
  let firstEl = resolveDOMNode(
    editor,
    nodeGet(editor, gridPaths[0], selected.root)
  ) as HTMLElement | null | undefined;
  const lastPath = gridPaths.at(-1);
  if (!lastPath) return;
  let lastEl = resolveDOMNode(
    editor,
    nodeGet(editor, lastPath, selected.root)
  ) as HTMLElement | null | undefined;
  if (!firstEl || !lastEl) {
    const els = editable.querySelectorAll<HTMLElement>(
      '[data-table-cell-selected="true"]'
    );
    firstEl ??= els[0] ?? null;
    lastEl ??= els.length ? els.item(els.length - 1) : null;
  }
  if (!firstEl || !lastEl) return;
  try {
    const domRange = doc.createRange();
    domRange.setStart(firstEl, 0);
    domRange.setEnd(lastEl, lastEl.childNodes.length);
    writeDOMSelectionRange(winSel, domRange);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      doc.removeEventListener('copy', cleanup, false);
      doc.removeEventListener('cut', cleanup, false);
      doc.removeEventListener('keyup', cleanup, true);
      clearTimeout(timer);
      if (
        winSel.anchorNode === domRange.startContainer &&
        winSel.anchorOffset === domRange.startOffset &&
        winSel.focusNode === domRange.endContainer &&
        winSel.focusOffset === domRange.endOffset
      ) {
        clearNativeSelectionPreservingFocus(editable);
      }
    };
    const timer = setTimeout(cleanup, 150);
    doc.addEventListener('copy', cleanup, false);
    doc.addEventListener('cut', cleanup, false);
    doc.addEventListener('keyup', cleanup, true);
  } catch {
    // Ignore disconnected DOM range errors during synthetic copy prep.
  }
}

/** React plugin for table row elements with selection attribute syncing. */
export const TableRowPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreTableRowPlugin, () => [
    TableCellPlugin,
    provide(slotFacet, {
      component: TableSelectionAttributesSync,
      name: 'afterEditable',
      pluginKey: CoreTableRowPlugin.key,
    }),
  ]);

/** React plugin for table blocks with keyboard navigation and cell selection. */
export const TablePlugin =
  /*#__PURE__*/
  withReactExtensions(CoreTablePlugin, () => [
    TableRowPlugin,
    provideViewFeature(tableViewFeature),
    keymap(CoreTablePlugin.key, {
      tab: {
        handler: ({ editor }) =>
          navigateTable(editor, { shiftKey: false }, 'Tab') ?? false,
        keys: 'tab',
        priority: 10,
      },
      untab: {
        handler: ({ editor }) =>
          navigateTable(editor, { shiftKey: true }, 'Tab') ?? false,
        keys: 'shift+tab',
        priority: 10,
      },
    }),
    provide(domEventFacet, {
      on: {
        compositionKeyDown: ({
          editor,
          event,
        }: {
          editor: Editor;
          event: KeyboardEvent;
        }) => {
          if (
            !editor.state.readOnly &&
            !event.isComposing &&
            isImeProcessKey(event)
          ) {
            navigateTable(
              editor,
              event,
              typeof event.key === 'string' ? event.key : ''
            );
          }
        },
        copy: writeSelectedCells,
        cut: writeSelectedCells,
        keyDown: ({
          editor,
          event,
        }: Readonly<{ editor: Editor; event: KeyboardEvent }>) => {
          if (
            event.defaultPrevented ||
            editor.state.readOnly ||
            event.isComposing ||
            ('nativeEvent' in event &&
              (event.nativeEvent as KeyboardEvent).isComposing)
          ) {
            return undefined;
          }
          const consume = () => {
            // native-override: table navigation and multi-cell selection own handled keys
            event.preventDefault();
            event.stopPropagation();
            return true;
          };
          if (typeof event.key !== 'string') {
            return !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey &&
              isImeProcessKey(event) &&
              navigateTable(editor, event, '')
              ? consume()
              : undefined;
          }
          const apple = usesAppleDOMHotkeys(event.currentTarget);
          const horizontal =
            event.key === 'ArrowLeft' || event.key === 'ArrowRight';
          const table = horizontal
            ? readActiveTableSelection(editor)?.table[0]
            : null;
          const key =
            table && isRtlDomElement(resolveDOMNode(editor, table))
              ? event.key === 'ArrowLeft'
                ? 'ArrowRight'
                : 'ArrowLeft'
              : event.key;

          if (
            !event.metaKey &&
            !event.ctrlKey &&
            (!event.shiftKey || key === 'Tab') &&
            (!event.altKey ||
              (apple && (key === 'ArrowUp' || key === 'ArrowDown'))) &&
            (key === 'Tab' ||
              key === 'Enter' ||
              key === 'Escape' ||
              horizontal ||
              key === 'ArrowUp' ||
              key === 'ArrowDown' ||
              isImeProcessKey(event))
          ) {
            const handled = navigateTable(editor, event, key);
            return handled ? consume() : handled;
          }
          if (
            event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            (key === 'ArrowUp' ||
              key === 'ArrowDown' ||
              key === 'ArrowLeft' ||
              key === 'ArrowRight') &&
            handleShiftArrowGridSelection(editor, key)
          ) {
            return consume();
          }
          if (
            (event.metaKey || event.ctrlKey) &&
            !event.altKey &&
            !event.shiftKey &&
            (event.key.toLowerCase() === 'c' || event.key.toLowerCase() === 'x')
          ) {
            prepareSyntheticCopyRange(editor);
          }
          if (
            !event.altKey &&
            !event.shiftKey &&
            (apple ? event.metaKey : event.ctrlKey) &&
            event.key.toLowerCase() === 'a' &&
            selectAllInTable(editor)
          ) {
            return consume();
          }
          if (
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            event.key.length === 1 &&
            !readAuthoredViewState(editor).authoredPreview
          ) {
            const sel = selectionGet(editor);
            if (sel?.kind === 'grid' || sel?.kind === 'node') {
              const view = readActiveTableSelection(editor);
              const isWholeTable =
                sel.kind === 'node' &&
                view !== null &&
                sel.paths.some((p) => pathEquals(p, view.table[1]));
              if (view?.rectangular && !isWholeTable) {
                editor.update((tx) => tx.run(InsertText, { text: event.key }));
                return consume();
              }
            }
          }
          return undefined;
        },
        paste: ({
          editor,
          event,
          onPasteResult,
        }: {
          editor: Editor;
          event: ClipboardEvent;
          onPasteResult?: (result: {
            diagnostics: readonly unknown[];
            inserted: boolean;
          }) => void;
        }) => {
          if (
            event.defaultPrevented ||
            !event.clipboardData ||
            editor.state.readOnly
          ) {
            return undefined;
          }
          const result = tablePasteCells(editor, event.clipboardData);
          if (!result) return undefined;
          onPasteResult?.(result);
          return true;
        },
      },
      pluginKey: CoreTablePlugin.key,
    }),
  ]);
