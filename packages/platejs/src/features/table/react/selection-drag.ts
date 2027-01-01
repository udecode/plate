import { openTableGrid } from '..';
import { type Editor, select, selectionOf } from '../../../core';
import { findCellSlotInGrid, resolveTableBlock } from '../table-map';
import {
  caretPointForKey,
  cellKeyOf,
  readActiveTableSelection,
} from './dom-utils';
import { selectCells } from './navigate';

/** The last drag of each editor, which ends when the next one starts. */
const drags = new WeakMap<Editor, AbortController>();

/** Selects cells while the pointer drags from one to another. */
export function startCellDrag({
  editor,
  event,
}: Readonly<{ editor: Editor; event: MouseEvent }>): void {
  const { altKey, button, ctrlKey, metaKey, shiftKey, target } = event;
  const anchor = cellKeyOf(target);
  const table = anchor && resolveTableBlock(editor, anchor);
  const isModified = altKey || ctrlKey || metaKey || shiftKey;
  const isChrome = (target as Element).closest('[data-table-overlay]');
  if (!table || button || isModified || isChrome) return;
  const putCaret = () => {
    const at = caretPointForKey(editor, anchor);
    if (at) editor.update((tx) => select(tx, at), { save: false });
  };
  const selection = selectionOf(editor);
  // A click in one of several selected cells puts the caret there.
  if (
    selection?.kind === 'grid' ||
    (selection?.kind === 'node' && selection.keys.length > 1)
  ) {
    putCaret();
  }
  const doc = (target as Element).ownerDocument;
  const stop = new AbortController();
  const { signal } = stop;
  let focus = anchor;
  drags.get(editor)?.abort();
  drags.set(editor, stop);

  const onMouseMove = (move: MouseEvent) => {
    if (!(move.buttons & 1)) {
      finish();
      return;
    }
    const over =
      cellKeyOf(move.target) ??
      cellKeyOf(doc.elementFromPoint(move.clientX, move.clientY));
    const grid = openTableGrid(editor, table.key);
    const from = grid && findCellSlotInGrid(grid, anchor);
    const to = grid && over && findCellSlotInGrid(grid, over);
    if (!from || !to || to.key === focus) return;
    focus = to.key;
    if (focus === anchor) {
      putCaret();
      return;
    }
    const isBack = (to.row - from.row || to.col - from.col) < 0;
    const start = caretPointForKey(editor, anchor, isBack);
    const end = caretPointForKey(editor, focus, !isBack);
    if (start && end) {
      editor.update((tx) => select(tx, { anchor: start, focus: end }));
    }
  };
  // The browser drags a range of text, which becomes a selection of cells at the end.
  const finish = () => {
    stop.abort();
    const view = readActiveTableSelection(editor);
    if (focus !== anchor && openTableGrid(editor, table.key)) {
      selectCells(editor, table.key, anchor, focus, table.root);
    } else if (
      view &&
      view.cells.length > 1 &&
      selectionOf(editor)?.kind === 'text'
    ) {
      selectCells(editor, view.tableKey, view.anchor, view.focus, view.root);
    }
  };
  const win = doc.defaultView;
  win?.addEventListener('mousemove', onMouseMove, { signal });
  win?.addEventListener('mouseup', finish, { signal });
  win?.addEventListener('blur', () => stop.abort(), { signal });
}
