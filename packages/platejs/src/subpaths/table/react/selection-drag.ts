import { useEffect } from 'react';

import {
  type Editor,
  isElementNode,
  nodeGet,
  type NodeKey,
  nodesGet,
  type Path,
  pathCompare,
  pathEquals,
  pointsEnd,
  pointsStart,
  type Selection,
  selectionGet,
} from '../../../core';
import type { TableElement } from '../../../features/table';
import {
  buildGridSelection,
  clearNativeSelectionPreservingFocus,
  expandRectangularCellPaths,
  readActiveTableSelection,
  resolveSelectionAnchorFocusPaths,
} from './dom-utils';

const DRAG_IGNORE_SELECTOR =
  '[data-table-resize-handle], [data-table-overlay], [data-table-column-handle], [data-table-extend-bar], [data-table-insert-line], .editor-row-drag-handle';
const CELL_SELECTOR = 'td[data-editor-node-key], th[data-editor-node-key]';

export function useTablePointerDragSelection(
  editor: Editor | null,
  resolveEditable: () => HTMLElement | null,
  syncSelectionAttributes: () => boolean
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
      readonly anchorCellPath: Path;
      crossedCell: boolean;
      currentCellKey: NodeKey;
      currentCellPath: Path;
      readonly tablePath: Path;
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

    const commitGrid = (gridSel: Selection) => {
      clearNativeSelectionPreservingFocus(editable);
      editor.tx((tx) => tx.setSelection(gridSel), {
        origin: 'table:selection',
        save: false,
      });
      clearNativeSelectionPreservingFocus(editable);
      syncSelectionAttributes();
    };

    const finishDrag = (commit: boolean) => {
      const active = drag;
      drag = null;
      detach();
      if (!active || !commit) return;

      if (active.currentCellKey !== active.anchorCellKey) {
        const tableNode = nodeGet(editor, active.tablePath);
        if (isElementNode(tableNode) && tableNode.type === 'table') {
          const depth = active.tablePath.length;
          const paths = expandRectangularCellPaths(
            tableNode as TableElement,
            active.tablePath,
            active.anchorCellPath[depth] ?? 0,
            active.anchorCellPath[depth + 1] ?? 0,
            active.currentCellPath[depth] ?? 0,
            active.currentCellPath[depth + 1] ?? 0
          );
          if (paths.length > 1) {
            commitGrid(
              buildGridSelection(
                active.tablePath,
                paths,
                active.anchorCellPath,
                active.currentCellPath
              )
            );
            return;
          }
        }
      }

      if (selectionGet(editor)?.kind !== 'text') return;
      const tableSel = readActiveTableSelection(editor);
      const pair =
        tableSel && tableSel.cells.length > 1
          ? resolveSelectionAnchorFocusPaths(editor, tableSel)
          : null;
      if (tableSel && pair) {
        commitGrid(
          buildGridSelection(
            tableSel.table[1],
            tableSel.cells.map(([, p]) => p),
            pair[0],
            pair[1],
            tableSel.root
          )
        );
      }
    };

    const handleMouseMove = (event: MouseEvent) => {
      if (!drag) return;
      if ((event.buttons & 1) === 0) {
        finishDrag(true);
        return;
      }
      const hoveredKey = findCell(event)?.getAttribute('data-editor-node-key');
      if (!hoveredKey || hoveredKey === drag.currentCellKey) return;
      const hoveredPath = nodesGet(editor, hoveredKey)?.[1];
      if (
        !hoveredPath ||
        hoveredPath.length < 3 ||
        !pathEquals(hoveredPath.slice(0, -2), drag.tablePath)
      ) {
        return;
      }
      drag.currentCellKey = hoveredKey;
      drag.currentCellPath = hoveredPath;

      if (hoveredKey !== drag.anchorCellKey) {
        drag.crossedCell = true;
        const backward = pathCompare(drag.anchorCellPath, hoveredPath) > 0;
        const anchor = backward
          ? pointsEnd(editor, drag.anchorCellPath)
          : pointsStart(editor, drag.anchorCellPath);
        const focus = backward
          ? pointsStart(editor, hoveredPath)
          : pointsEnd(editor, hoveredPath);
        if (anchor && focus) {
          editor.tx((tx) => tx.setSelection({ anchor, focus, kind: 'text' }));
        }
      } else if (drag.crossedCell) {
        const pt = pointsStart(editor, drag.anchorCellPath);
        if (pt) {
          editor.tx((tx) =>
            tx.setSelection({ anchor: pt, focus: pt, kind: 'text' })
          );
        }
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
          ? cellEl.getAttribute('data-editor-node-key')
          : null;
      const cellPath = cellKey ? nodesGet(editor, cellKey)?.[1] : null;
      if (!cellKey || !cellPath || cellPath.length < 3) return;
      const tablePath = cellPath.slice(0, -2);
      const tableNode = nodeGet(editor, tablePath);
      if (!isElementNode(tableNode) || tableNode.type !== 'table') return;

      const curSel = selectionGet(editor);
      if (curSel?.kind === 'grid') {
        const pt = pointsStart(editor, cellPath, curSel.root);
        if (pt) {
          editor.tx(
            (tx) =>
              tx.setSelection({
                anchor: pt,
                focus: pt,
                kind: 'text',
                ...(curSel.root !== undefined ? { root: curSel.root } : {}),
              }),
            { origin: 'table:selection', save: false }
          );
          syncSelectionAttributes();
        }
      }

      drag = {
        anchorCellKey: cellKey,
        anchorCellPath: cellPath,
        crossedCell: false,
        currentCellKey: cellKey,
        currentCellPath: cellPath,
        tablePath,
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
  }, [editor, resolveEditable, syncSelectionAttributes]);
}
