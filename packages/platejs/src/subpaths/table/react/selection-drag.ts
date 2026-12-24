import { useEffect } from 'react';

import {
  type Editor,
  isElementNode,
  type NodeKey,
  type Path,
  type Selection,
  pathCompare,
  pathEquals,
  nodeGet,
  nodeKey,
  nodesGet,
  pointsEnd,
  pointsStart,
  selectionGet,
} from '../../../core';
import type { TableElement } from '../../../features/table';
import {
  buildGridSelection,
  clearNativeSelectionPreservingFocus,
  expandRectangularCellPaths,
  readActiveTableSelection,
} from './dom-utils';

const DRAG_IGNORE_SELECTOR =
  '[data-table-resize-handle], [data-table-overlay], [data-table-column-handle], [data-table-extend-bar], [data-table-insert-line], .editor-row-drag-handle';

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
    const listenerTarget = win ?? doc;

    interface TableDragState {
      readonly anchorCellKey: NodeKey;
      readonly anchorCellPath: Path;
      crossedCell: boolean;
      currentCellKey: NodeKey;
      currentCellPath: Path;
      readonly tablePath: Path;
    }

    let drag: TableDragState | null = null;

    const findCellInEditable = (
      event: MouseEvent
    ): HTMLTableCellElement | null => {
      const fromTarget =
        event.target instanceof Element
          ? event.target.closest<HTMLTableCellElement>(
              'td[data-editor-node-key], th[data-editor-node-key]'
            )
          : null;
      if (fromTarget && editable.contains(fromTarget)) return fromTarget;
      const fromPoint = doc
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLTableCellElement>(
          'td[data-editor-node-key], th[data-editor-node-key]'
        );
      return fromPoint && editable.contains(fromPoint) ? fromPoint : null;
    };

    const detachDragListeners = () => {
      listenerTarget.removeEventListener(
        'mousemove',
        handleMouseMove as EventListener
      );
      listenerTarget.removeEventListener('mouseup', handleMouseUp);
      if (win) win.removeEventListener('blur', handleBlur);
    };

    const commitGridSelection = (gridSel: Selection) => {
      clearNativeSelectionPreservingFocus(editable);
      editor.tx(
        (tx) => {
          tx.setSelection(gridSel);
        },
        { origin: 'table:selection', save: false }
      );
      clearNativeSelectionPreservingFocus(editable);
      if (selectionGet(editor)?.kind !== 'grid') {
        editor.tx(
          (tx) => {
            tx.setSelection(gridSel);
          },
          { origin: 'table:selection', save: false }
        );
      }
      syncSelectionAttributes();
    };

    const finishDrag = (commitNodeSelection: boolean) => {
      const activeDrag = drag;
      drag = null;
      detachDragListeners();
      if (!activeDrag || !commitNodeSelection) return;

      if (activeDrag.currentCellKey !== activeDrag.anchorCellKey) {
        const tableNode = nodeGet(editor, activeDrag.tablePath);
        if (
          tableNode &&
          isElementNode(tableNode) &&
          tableNode.type === 'table'
        ) {
          const depth = activeDrag.tablePath.length;
          const paths = expandRectangularCellPaths(
            tableNode as TableElement,
            activeDrag.tablePath,
            activeDrag.anchorCellPath[depth] ?? 0,
            activeDrag.anchorCellPath[depth + 1] ?? 0,
            activeDrag.currentCellPath[depth] ?? 0,
            activeDrag.currentCellPath[depth + 1] ?? 0
          );
          if (paths.length > 1) {
            commitGridSelection(
              buildGridSelection(
                activeDrag.tablePath,
                paths,
                activeDrag.anchorCellPath,
                activeDrag.currentCellPath
              )
            );
            return;
          }
        }
      }

      const sel = selectionGet(editor);
      if (sel?.kind === 'text') {
        const tableSel = readActiveTableSelection(editor);
        if (tableSel && tableSel.cells.length > 1) {
          const paths = tableSel.cells.map(([, p]) => p);
          const anchorEntry =
            tableSel.cells.find(
              ([cell]) =>
                nodeKey(editor, cell, tableSel.root) === tableSel.anchor
            ) ?? tableSel.cells[0];
          const focusEntry =
            tableSel.cells.find(
              ([cell]) =>
                nodeKey(editor, cell, tableSel.root) === tableSel.focus
            ) ??
            tableSel.cells.at(-1) ??
            anchorEntry;
          commitGridSelection(
            buildGridSelection(
              tableSel.table[1],
              paths,
              anchorEntry[1],
              focusEntry[1],
              tableSel.root
            )
          );
        }
      }
    };

    const handleMouseMove = (event: MouseEvent) => {
      if (!drag) return;
      if ((event.buttons & 1) === 0) {
        finishDrag(true);
        return;
      }
      const hoveredCell = findCellInEditable(event);
      if (!hoveredCell) return;
      const hoveredKey = hoveredCell.getAttribute('data-editor-node-key');
      if (!hoveredKey || hoveredKey === drag.currentCellKey) return;
      const hoveredEntry = nodesGet(editor, hoveredKey);
      if (!hoveredEntry || hoveredEntry[1].length < 3) return;
      const hoveredPath = hoveredEntry[1];
      if (!pathEquals(hoveredPath.slice(0, -2), drag.tablePath)) return;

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
          editor.tx((tx) => {
            tx.setSelection({ anchor, focus, kind: 'text' });
          });
        }
      } else if (drag.crossedCell) {
        const originPt = pointsStart(editor, drag.anchorCellPath);
        if (originPt) {
          editor.tx((tx) => {
            tx.setSelection({
              anchor: originPt,
              focus: originPt,
              kind: 'text',
            });
          });
        }
      }
    };

    const handleMouseUp = () => {
      finishDrag(true);
    };

    const handleBlur = () => {
      finishDrag(false);
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const { target } = event;
      if (!(target instanceof Element)) return;
      if (target.closest(DRAG_IGNORE_SELECTOR)) return;

      const cellEl = target.closest<HTMLTableCellElement>(
        'td[data-editor-node-key], th[data-editor-node-key]'
      );
      if (!cellEl || !editable.contains(cellEl)) return;
      const cellKey = cellEl.getAttribute('data-editor-node-key');
      if (!cellKey) return;
      const cellEntry = nodesGet(editor, cellKey);
      if (!cellEntry || cellEntry[1].length < 3) return;
      const cellPath = cellEntry[1];
      const tablePath = cellPath.slice(0, -2);
      const tableNode = nodeGet(editor, tablePath);
      if (
        !tableNode ||
        !isElementNode(tableNode) ||
        tableNode.type !== 'table'
      ) {
        return;
      }

      const curSel = selectionGet(editor);
      if (curSel?.kind === 'grid') {
        const startPt = pointsStart(editor, cellPath, curSel.root);
        if (startPt) {
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: startPt,
                focus: startPt,
                kind: 'text',
                ...(curSel.root !== undefined ? { root: curSel.root } : {}),
              });
            },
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
      listenerTarget.addEventListener(
        'mousemove',
        handleMouseMove as EventListener
      );
      listenerTarget.addEventListener('mouseup', handleMouseUp);
      if (win) win.addEventListener('blur', handleBlur);
    };

    editable.addEventListener('mousedown', handleMouseDown);
    return () => {
      editable.removeEventListener('mousedown', handleMouseDown);
      listenerTarget.removeEventListener(
        'mousemove',
        handleMouseMove as EventListener
      );
      listenerTarget.removeEventListener('mouseup', handleMouseUp);
      if (win) win.removeEventListener('blur', handleBlur);
      finishDrag(false);
    };
  }, [editor, resolveEditable, syncSelectionAttributes]);
}
