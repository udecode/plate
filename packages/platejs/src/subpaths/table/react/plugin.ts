import {
  domEventFacet,
  type Editor,
  isElementNode,
  keymap,
  type Path,
  pathCompare,
  pathEquals,
  getEditableElement,
  InsertText,
  nodeGet,
  nodeKey,
  pointsEnd,
  pointsStart,
  provide,
  resolveDOMNode,
  selectionGet,
  slotFacet,
} from '../../../core';
import { usesAppleDOMHotkeys, writeDOMSelectionRange } from '../../../dom';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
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
  isRtlDomElement,
  readActiveTableSelection,
  readAuthoredViewState,
} from './dom-utils';
import {
  isImeProcessKey,
  navigateTable,
  selectAllInTable,
  writeSelectedCells,
} from './navigate';
import { TableSelectionAttributesSync } from './selection-sync';

/** React plugin for table cell elements. */
// oxlint-disable-next-line plate/no-second-name -- v54 compatibility React plugin alias kept under v54 scope freeze; expires 2027-02-28; approved zbeyens
export const TableCellPlugin = BaseTableCellPlugin;

/** React plugin for table row elements with selection attribute syncing. */
export const TableRowPlugin =
  /*#__PURE__*/
  withReactExtensions(BaseTableRowPlugin, () => [
    TableCellPlugin,
    provide(slotFacet, {
      component: TableSelectionAttributesSync,
      name: 'afterEditable',
      pluginKey: BaseTableRowPlugin.key,
    }),
  ]);

/** React plugin for table blocks with keyboard navigation and cell selection. */
export const TablePlugin =
  /*#__PURE__*/
  withReactExtensions(BaseTablePlugin, () => [
    TableRowPlugin,
    provideViewFeature(tableViewFeature),
    keymap(BaseTablePlugin.key, {
      tab: {
        keys: 'tab',
        priority: 10,
        handler: ({ editor }) =>
          navigateTable(editor, { shiftKey: false }, 'Tab') ?? false,
      },
      untab: {
        keys: 'shift+tab',
        priority: 10,
        handler: ({ editor }) =>
          navigateTable(editor, { shiftKey: true }, 'Tab') ?? false,
      },
    }),
    provide(domEventFacet, {
      on: {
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
        copy: writeSelectedCells,
        cut: writeSelectedCells,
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
          if (typeof event.key !== 'string') {
            if (
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey &&
              isImeProcessKey(event)
            ) {
              const handled = navigateTable(editor, event, '');
              if (handled) {
                // native-override: keep the DOM caret at the table navigation target.
                event.preventDefault();
                event.stopPropagation();
              }
              return handled;
            }
            return undefined;
          }
          const apple = usesAppleDOMHotkeys(event.currentTarget);
          const horizontal =
            event.key === 'ArrowLeft' || event.key === 'ArrowRight';
          const table = horizontal
            ? readActiveTableSelection(editor)?.table[0]
            : null;
          const rtl = table && isRtlDomElement(resolveDOMNode(editor, table));
          const key = rtl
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
            if (handled) {
              // native-override: keep the DOM caret at the table navigation target.
              event.preventDefault();
              event.stopPropagation();
            }
            return handled;
          }
          if (
            event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            (key === 'ArrowUp' ||
              key === 'ArrowDown' ||
              key === 'ArrowLeft' ||
              key === 'ArrowRight')
          ) {
            const sel = selectionGet(editor);
            let gridContext: {
              readonly anchorCell: readonly [number, number];
              readonly focusCell: readonly [number, number];
              readonly root?: string;
              readonly tableNode: TableElement;
              readonly tablePath: Path;
            } | null = null;
            if (sel?.kind === 'grid') {
              const tableNode = nodeGet(editor, sel.tablePath, sel.root);
              if (
                tableNode &&
                isElementNode(tableNode) &&
                tableNode.type === 'table' &&
                tableNode.children.length > 0
              ) {
                gridContext = {
                  anchorCell: sel.anchorCell,
                  focusCell: sel.focusCell,
                  root: sel.root,
                  tableNode: tableNode as TableElement,
                  tablePath: sel.tablePath,
                };
              }
            } else if (sel?.kind === 'text' || sel?.kind === 'node') {
              const tableSel = readActiveTableSelection(editor);
              const isWholeTableBlockSel =
                sel.kind === 'node' &&
                tableSel !== null &&
                sel.paths.some((p) => pathEquals(p, tableSel.table[1]));
              if (
                tableSel &&
                !isWholeTableBlockSel &&
                tableSel.table[0].children.length > 0 &&
                (sel.kind === 'node' || tableSel.cells.length > 1)
              ) {
                const [tableNode, tablePath] = tableSel.table;
                const depth = tablePath.length;
                let anchorCellPath: Path | null = null;
                let focusCellPath: Path | null = null;
                for (const [cellNode, cellPath] of tableSel.cells) {
                  const cellKey =
                    nodeKey(editor, cellNode, tableSel.root) ??
                    nodeKey(editor, cellPath, tableSel.root);
                  if (cellKey === tableSel.anchor) anchorCellPath = cellPath;
                  if (cellKey === tableSel.focus) focusCellPath = cellPath;
                }
                if (!anchorCellPath) {
                  anchorCellPath = tableSel.cells[0]?.[1] ?? null;
                }
                if (!focusCellPath) {
                  focusCellPath = tableSel.cells.at(-1)?.[1] ?? anchorCellPath;
                }
                if (
                  anchorCellPath &&
                  focusCellPath &&
                  anchorCellPath.length >= depth + 2 &&
                  focusCellPath.length >= depth + 2
                ) {
                  const aRow = anchorCellPath[depth];
                  const aCol = anchorCellPath[depth + 1];
                  const fRow = focusCellPath[depth];
                  const fCol = focusCellPath[depth + 1];
                  if (
                    aRow !== undefined &&
                    aCol !== undefined &&
                    fRow !== undefined &&
                    fCol !== undefined
                  ) {
                    gridContext = {
                      anchorCell: [aRow, aCol],
                      focusCell: [fRow, fCol],
                      root: tableSel.root,
                      tableNode,
                      tablePath,
                    };
                  }
                }
              } else if (
                sel.kind === 'text' &&
                tableSel &&
                !isWholeTableBlockSel &&
                tableSel.table[0].children.length > 0 &&
                tableSel.cells.length === 1
              ) {
                const [tableNode, tablePath] = tableSel.table;
                const depth = tablePath.length;
                const onlyCellPath = tableSel.cells[0]?.[1];
                const rowIdx = onlyCellPath?.[depth];
                const colIdx = onlyCellPath?.[depth + 1];
                if (
                  onlyCellPath &&
                  rowIdx !== undefined &&
                  colIdx !== undefined
                ) {
                  const movingForward =
                    key === 'ArrowRight' || key === 'ArrowDown';
                  const boundaryPt = movingForward
                    ? pointsEnd(editor, onlyCellPath, tableSel.root)
                    : pointsStart(editor, onlyCellPath, tableSel.root);
                  const atBoundary = Boolean(
                    boundaryPt &&
                    boundaryPt.offset === sel.focus.offset &&
                    pathEquals(boundaryPt.path, sel.focus.path)
                  );
                  const dr =
                    key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
                  const dc =
                    key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
                  const nextRow = rowIdx + dr;
                  const targetRow =
                    nextRow >= 0 && nextRow < tableNode.children.length
                      ? tableNode.children[nextRow]
                      : undefined;
                  const nextCol = colIdx + dc;
                  const hasAdjacentCell = Boolean(
                    targetRow &&
                    isElementNode(targetRow) &&
                    nextCol >= 0 &&
                    nextCol < targetRow.children.length &&
                    (nextRow !== rowIdx || nextCol !== colIdx)
                  );
                  if (atBoundary && hasAdjacentCell) {
                    gridContext = {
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
            if (gridContext) {
              const dr = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
              const dc =
                key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
              const { anchorCell, focusCell, root, tableNode, tablePath } =
                gridContext;
              const nextRow = Math.max(
                0,
                Math.min(tableNode.children.length - 1, focusCell[0] + dr)
              );
              const targetRow = tableNode.children[nextRow];
              if (
                targetRow &&
                isElementNode(targetRow) &&
                targetRow.children.length > 0
              ) {
                const nextCol = Math.max(
                  0,
                  Math.min(targetRow.children.length - 1, focusCell[1] + dc)
                );
                if (nextRow !== focusCell[0] || nextCol !== focusCell[1]) {
                  const anchorRow = anchorCell[0];
                  const anchorCol = anchorCell[1];
                  const anchorPath: Path = [...tablePath, anchorRow, anchorCol];
                  const focusPath: Path = [...tablePath, nextRow, nextCol];
                  const paths = expandRectangularCellPaths(
                    tableNode,
                    tablePath,
                    anchorRow,
                    anchorCol,
                    nextRow,
                    nextCol
                  );
                  if (paths.length > 0) {
                    const nextSel = buildGridSelection(
                      tablePath,
                      paths,
                      anchorPath,
                      focusPath,
                      root
                    );
                    editor.tx(
                      (tx) => {
                        tx.setSelection(nextSel);
                      },
                      { origin: 'table:selection', save: false }
                    );
                    const editable =
                      (getEditableElement(editor) as
                        | HTMLElement
                        | null
                        | undefined) ?? null;
                    clearNativeSelectionPreservingFocus(editable);
                  }
                }
                // native-override: extend multi-cell table grid selection on Shift+Arrow instead of native text selection
                event.preventDefault();
                event.stopPropagation();
                return true;
              }
            }
          }
          if (
            (event.metaKey || event.ctrlKey) &&
            !event.altKey &&
            !event.shiftKey &&
            (event.key.toLowerCase() === 'c' || event.key.toLowerCase() === 'x')
          ) {
            const selected = readActiveTableSelection(editor);
            if (selected?.rectangular && selected.cells.length > 1) {
              const gridPaths = selected.cells
                .map(([, path]) => path)
                .sort(pathCompare);
              const editable =
                (getEditableElement(editor) as
                  | HTMLElement
                  | null
                  | undefined) ?? null;
              const doc = editable?.ownerDocument ?? null;
              const win = doc?.defaultView ?? null;
              const winSel = win?.getSelection?.() ?? null;
              if (
                editable &&
                doc &&
                editable.contains(doc.activeElement) &&
                winSel &&
                winSel.isCollapsed
              ) {
                const firstPath = gridPaths[0];
                const lastPath = gridPaths.at(-1);
                let firstCellEl =
                  firstPath !== undefined
                    ? (resolveDOMNode(
                        editor,
                        nodeGet(editor, firstPath, selected.root)
                      ) as HTMLElement | null | undefined)
                    : null;
                let lastCellEl =
                  lastPath !== undefined
                    ? (resolveDOMNode(
                        editor,
                        nodeGet(editor, lastPath, selected.root)
                      ) as HTMLElement | null | undefined)
                    : null;
                if (!firstCellEl || !lastCellEl) {
                  const selectedEls = editable.querySelectorAll<HTMLElement>(
                    '[data-table-cell-selected="true"]'
                  );
                  firstCellEl ??= selectedEls[0] ?? null;
                  lastCellEl ??=
                    selectedEls.length > 0
                      ? selectedEls.item(selectedEls.length - 1)
                      : null;
                }
                if (firstCellEl && lastCellEl) {
                  try {
                    const domRange = doc.createRange();
                    domRange.setStart(firstCellEl, 0);
                    domRange.setEnd(lastCellEl, lastCellEl.childNodes.length);
                    writeDOMSelectionRange(winSel, domRange);

                    let cleaned = false;
                    const cleanup = () => {
                      if (cleaned) return;
                      cleaned = true;
                      doc.removeEventListener('copy', onClipDone, false);
                      doc.removeEventListener('cut', onClipDone, false);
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
                    const onClipDone = () => {
                      cleanup();
                    };
                    const timer = setTimeout(cleanup, 150);
                    doc.addEventListener('copy', onClipDone, false);
                    doc.addEventListener('cut', onClipDone, false);
                    doc.addEventListener('keyup', cleanup, true);
                  } catch {
                    // Ignore disconnected range errors.
                  }
                }
              }
            }
          }
          if (
            !event.altKey &&
            !event.shiftKey &&
            (apple ? event.metaKey : event.ctrlKey) &&
            event.key.toLowerCase() === 'a' &&
            selectAllInTable(editor)
          ) {
            // native-override: progressive table select-all selects table cells instead of the entire document
            event.preventDefault();
            event.stopPropagation();
            return true;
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
              const isWholeTableBlockSel =
                sel.kind === 'node' &&
                view !== null &&
                sel.paths.some((p) => pathEquals(p, view.table[1]));
              if (view?.rectangular && !isWholeTableBlockSel) {
                editor.update((tx) => {
                  tx.run(InsertText, { text: event.key });
                });
                // native-override: grid selections clear the native DOM range, so printable keys must route through insertText
                event.preventDefault();
                event.stopPropagation();
                return true;
              }
            }
          }
          return undefined;
        },
      },
      pluginKey: BaseTablePlugin.key,
    }),
  ]);
