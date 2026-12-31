import { useCallback, useEffect } from 'react';

import {
  type Editor,
  type NodeKey,
  select,
  type Selection,
  selectionOf,
} from '../../../core';
import { openTableGrid } from '../../../features/table';
import {
  findCellSlotInGrid,
  resolveTableBlock,
} from '../../../features/table/grid';
import { type SlotProps, useOptionalEditor } from '../../../react';
import {
  caretPointForKey,
  getEditorEditable,
  preserveTableEditorFocus,
  readActiveTableSelection,
  useTableEditableElement,
} from './dom-utils';

const DRAG_IGNORE_SELECTOR =
  '[data-table-resize-handle], [data-table-overlay], [data-table-column-handle], [data-table-extend-bar], [data-table-insert-line], .editor-row-drag-handle';
const CELL_SELECTOR = 'td[data-editor-node-key], th[data-editor-node-key]';

/** Selects cells while the pointer drags from one to another. Draws nothing. */
export function TableCellDragSelection({
  editor: slotEditor,
  mounted,
}: Partial<SlotProps> = {}): null {
  const ctxEditor = useOptionalEditor();
  const editor = slotEditor ?? ctxEditor;
  const editableFromHook = useTableEditableElement(editor);
  const resolveEditable = useCallback(
    (): HTMLElement | null =>
      mounted?.host ??
      editableFromHook ??
      (editor ? getEditorEditable(editor) : null),
    [editableFromHook, editor, mounted]
  );
  useTablePointerDragSelection(editor, resolveEditable);
  return null;
}

function useTablePointerDragSelection(
  editor: Editor | null,
  resolveEditable: () => HTMLElement | null
): void {
  useEffect(() => {
    if (!editor) return undefined;
    const editable = resolveEditable();
    if (!editable) return undefined;
    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const targetWin = win ?? doc;

    let drag: {
      readonly anchorCellKey: NodeKey;
      crossedCell: boolean;
      currentCellKey: NodeKey;
      readonly root?: string;
      readonly tableKey: NodeKey;
    } | null = null;

    const findCell = (event: MouseEvent): HTMLTableCellElement | null => {
      const hit =
        (event.target instanceof Element
          ? event.target.closest<HTMLTableCellElement>(CELL_SELECTOR)
          : null) ??
        doc
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest<HTMLTableCellElement>(CELL_SELECTOR) ??
        null;
      return hit && editable.contains(hit) ? hit : null;
    };

    const detach = () => {
      targetWin.removeEventListener(
        'mousemove',
        handleMouseMove as EventListener
      );
      targetWin.removeEventListener('mouseup', handleMouseUp);
      win?.removeEventListener('blur', handleBlur);
    };

    const commitGrid = (gridSel: Selection, root?: string) => {
      editor.update((tx) => select(tx, gridSel), {
        save: false,
        tags: ['table:selection'],
      });
      preserveTableEditorFocus(editor, root);
    };

    const finishDrag = (commit: boolean) => {
      const active = drag;
      drag = null;
      detach();
      if (!active || !commit) return;

      if (active.currentCellKey !== active.anchorCellKey) {
        const grid = openTableGrid(editor, active.tableKey);
        if (
          grid &&
          findCellSlotInGrid(grid, active.anchorCellKey) &&
          findCellSlotInGrid(grid, active.currentCellKey)
        ) {
          commitGrid(
            {
              anchor: active.anchorCellKey,
              focus: active.currentCellKey,
              kind: 'grid',
              table: active.tableKey,
            },
            active.root
          );
          return;
        }
      }

      if (selectionOf(editor)?.kind !== 'text') return;
      const tableSel = readActiveTableSelection(editor);
      if (tableSel && tableSel.cells.length > 1) {
        commitGrid(
          {
            anchor: tableSel.anchor,
            focus: tableSel.focus,
            kind: 'grid',
            table: tableSel.tableKey,
          },
          tableSel.root
        );
      }
    };

    const handleMouseMove = (event: MouseEvent) => {
      if (!drag) return;
      if ((event.buttons & 1) === 0) {
        finishDrag(true);
        return;
      }
      const hoveredKey = findCell(event)?.getAttribute(
        'data-editor-node-key'
      ) as NodeKey | null;
      if (!hoveredKey || hoveredKey === drag.currentCellKey) return;
      const grid = openTableGrid(editor, drag.tableKey);
      const anchorSlot = grid
        ? findCellSlotInGrid(grid, drag.anchorCellKey)
        : null;
      const hoveredSlot = grid ? findCellSlotInGrid(grid, hoveredKey) : null;
      if (!grid || !anchorSlot || !hoveredSlot) return;

      drag.currentCellKey = hoveredKey;

      if (hoveredKey !== drag.anchorCellKey) {
        drag.crossedCell = true;
        const backward =
          anchorSlot.row > hoveredSlot.row ||
          (anchorSlot.row === hoveredSlot.row &&
            anchorSlot.col > hoveredSlot.col);
        const anchor = caretPointForKey(editor, drag.anchorCellKey, backward);
        const focus = caretPointForKey(editor, hoveredKey, !backward);
        if (anchor && focus) {
          editor.update((tx) => select(tx, { anchor, focus }));
        }
      } else if (drag.crossedCell) {
        const pt = caretPointForKey(editor, drag.anchorCellKey, false);
        if (pt) editor.update((tx) => select(tx, pt));
      }
    };

    const handleMouseUp = () => finishDrag(true);
    const handleBlur = () => finishDrag(false);

    const handleMouseDown = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element) ||
        event.target.closest(DRAG_IGNORE_SELECTOR)
      ) {
        return;
      }
      const cellEl = event.target.closest<HTMLTableCellElement>(CELL_SELECTOR);
      const cellKey =
        cellEl && editable.contains(cellEl)
          ? (cellEl.getAttribute('data-editor-node-key') as NodeKey | null)
          : null;
      if (!cellKey) return;
      const tableBlock = resolveTableBlock(editor, cellKey);
      if (!tableBlock) return;
      const grid = openTableGrid(editor, tableBlock.key);
      if (!grid || !findCellSlotInGrid(grid, cellKey)) return;

      const curSel = selectionOf(editor);
      if (curSel?.kind === 'grid') {
        const pt = caretPointForKey(editor, cellKey, false);
        if (pt) {
          editor.update((tx) => select(tx, pt), {
            save: false,
            tags: ['table:selection'],
          });
        }
      }

      drag = {
        anchorCellKey: cellKey,
        crossedCell: false,
        currentCellKey: cellKey,
        ...(tableBlock.root ? { root: tableBlock.root } : {}),
        tableKey: tableBlock.key,
      };
      targetWin.addEventListener('mousemove', handleMouseMove as EventListener);
      targetWin.addEventListener('mouseup', handleMouseUp);
      win?.addEventListener('blur', handleBlur);
    };

    editable.addEventListener('mousedown', handleMouseDown);
    return () => {
      editable.removeEventListener('mousedown', handleMouseDown);
      finishDrag(false);
    };
  }, [editor, resolveEditable]);
}
