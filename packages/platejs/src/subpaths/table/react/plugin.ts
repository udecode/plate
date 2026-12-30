import {
  definePlugin,
  type Editor,
  elementOf,
  InsertText,
  keymap,
  type NodeKey,
  select,
  selectionOf,
} from '../../../core';
import { domEvents, resolveDOMNode, usesAppleDOMHotkeys } from '../../../dom';
import {
  openTableGrid,
  TableCellPlugin,
  TablePlugin as CoreTablePlugin,
  TableRowPlugin as CoreTableRowPlugin,
  tablePasteCells,
  type TablePluginOptions,
} from '../../../features/table';
import { findCellSlotInGrid } from '../../../features/table/grid';
import { slotView } from '../../../react';
import {
  caretPointForKey,
  isRtlDomElement,
  pointEquals,
  preserveTableEditorFocus,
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

function handleShiftArrowGridSelection(
  editor: Editor,
  key: 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp'
): boolean {
  const sel = selectionOf(editor);
  const dr = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
  const dc = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;

  let ctx: Readonly<{
    anchorKey: NodeKey;
    focusKey: NodeKey;
    root?: string;
    tableKey: NodeKey;
  }> | null = null;

  if (sel?.kind === 'grid') {
    const tableBlock = elementOf(editor, sel.table);
    if (tableBlock?.node.type === 'table') {
      ctx = {
        anchorKey: sel.anchor,
        focusKey: sel.focus,
        root: tableBlock.root,
        tableKey: sel.table,
      };
    }
  } else if (sel?.kind === 'text' || sel?.kind === 'node') {
    const tableSel = readActiveTableSelection(editor);
    const isWholeTable =
      sel.kind === 'node' &&
      tableSel !== null &&
      sel.keys.includes(tableSel.tableKey);
    if (tableSel && !isWholeTable) {
      if (sel.kind === 'node' || tableSel.cells.length > 1) {
        ctx = {
          anchorKey: tableSel.anchor,
          focusKey: tableSel.focus,
          root: tableSel.root,
          tableKey: tableSel.tableKey,
        };
      } else if (sel.kind === 'text' && tableSel.cells.length === 1) {
        const onlyCellKey = tableSel.cells[0]?.[1];
        const grid = onlyCellKey
          ? openTableGrid(editor, tableSel.tableKey)
          : null;
        const slot =
          grid && onlyCellKey ? findCellSlotInGrid(grid, onlyCellKey) : null;
        if (onlyCellKey && grid && slot) {
          const boundaryPt = caretPointForKey(
            editor,
            onlyCellKey,
            key === 'ArrowRight' || key === 'ArrowDown'
          );
          const nextRow = slot.row + dr;
          const nextCol = slot.col + dc;
          if (
            boundaryPt &&
            pointEquals(boundaryPt, sel.range.focus) &&
            nextRow >= 0 &&
            nextRow < grid.rows &&
            nextCol >= 0 &&
            nextCol < grid.columns
          ) {
            ctx = {
              anchorKey: onlyCellKey,
              focusKey: onlyCellKey,
              root: tableSel.root,
              tableKey: tableSel.tableKey,
            };
          }
        }
      }
    }
  }

  if (!ctx) return false;
  const { anchorKey, focusKey, root, tableKey } = ctx;
  const grid = openTableGrid(editor, tableKey);
  if (!grid || grid.rows === 0 || grid.columns === 0) return false;
  const anchorSlot = findCellSlotInGrid(grid, anchorKey);
  const focusSlot = findCellSlotInGrid(grid, focusKey);
  if (!anchorSlot || !focusSlot) return false;

  const nextRow = Math.max(0, Math.min(grid.rows - 1, focusSlot.row + dr));
  const nextCol = Math.max(0, Math.min(grid.columns - 1, focusSlot.col + dc));
  const nextCell = grid.cell(nextRow, nextCol);
  if (nextCell && nextCell.key !== focusSlot.key) {
    editor.update(
      (tx) =>
        select(tx, {
          anchor: anchorSlot.key,
          focus: nextCell.key,
          kind: 'grid',
          table: tableKey,
        }),
      { save: false, tags: ['table:selection'] }
    );
    preserveTableEditorFocus(editor, root);
  }
  return true;
}

/** React plugin for table row elements with selection attribute syncing. */
export const TableRowPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      TableCellPlugin,
      slotView('afterEditable', TableSelectionAttributesSync),
    ],
    key: CoreTableRowPlugin.key,
    options: {},
    requires: [CoreTableRowPlugin, TableCellPlugin],
  });

/** React plugin for table blocks with keyboard navigation and cell selection. */
export const TablePlugin =
  /*#__PURE__*/
  definePlugin<TablePluginOptions>({
    build: () => [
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
      domEvents({
        copy: ({ editor, event }) => writeSelectedCells({ editor, event }),
        cut: ({ editor, event }) => writeSelectedCells({ editor, event }),
        keydown: ({ editor, event }) => {
          if (event.defaultPrevented || editor.readOnly || event.isComposing) {
            return undefined;
          }
          if (typeof event.key !== 'string') {
            return !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey &&
              isImeProcessKey(event) &&
              Boolean(navigateTable(editor, event, ''))
              ? true
              : undefined;
          }
          const targetWin =
            event.currentTarget &&
            typeof event.currentTarget === 'object' &&
            'ownerDocument' in event.currentTarget
              ? ((
                  event.currentTarget as {
                    readonly ownerDocument?: Document | null;
                  }
                ).ownerDocument?.defaultView ?? undefined)
              : undefined;
          const apple = usesAppleDOMHotkeys(targetWin);
          const horizontal =
            event.key === 'ArrowLeft' || event.key === 'ArrowRight';
          const tableSel = horizontal ? readActiveTableSelection(editor) : null;
          const tableDom = tableSel
            ? resolveDOMNode(editor, tableSel.tableKey)
            : null;
          const key =
            tableDom && isRtlDomElement(tableDom)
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
            return navigateTable(editor, event, key) ? true : undefined;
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
            return true;
          }
          if (
            !event.altKey &&
            !event.shiftKey &&
            (apple ? event.metaKey : event.ctrlKey) &&
            event.key.toLowerCase() === 'a' &&
            selectAllInTable(editor)
          ) {
            return true;
          }
          if (
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            event.key.length === 1 &&
            !readAuthoredViewState(editor).authoredPreview
          ) {
            const sel = selectionOf(editor);
            if (sel?.kind === 'grid' || sel?.kind === 'node') {
              const view = readActiveTableSelection(editor);
              const isWholeTable =
                sel.kind === 'node' &&
                view !== null &&
                sel.keys.includes(view.tableKey);
              if (
                view?.rectangular &&
                !isWholeTable &&
                elementOf(editor, view.tableKey)
              ) {
                editor.update((tx) => tx.run(InsertText, event.key));
                return true;
              }
            }
          }
          return undefined;
        },
        paste: ({ editor, event }) => {
          if (
            event.defaultPrevented ||
            !event.clipboardData ||
            editor.readOnly
          ) {
            return undefined;
          }
          const result = tablePasteCells(editor, event.clipboardData);
          return result ? true : undefined;
        },
      }),
    ],
    key: CoreTablePlugin.key,
    options: {},
    requires: [CoreTablePlugin, TableRowPlugin],
  });
