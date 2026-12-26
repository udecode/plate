import {
  type Editor,
  getEditableElement,
  isElementNode,
  nodeGet,
  type Path,
  pathEquals,
  pointEquals,
  pointsEnd,
  pointsStart,
  rangeIsCollapsed,
  rangesGet,
  resolveDOMNode,
  resolveDOMRange,
  selectionGet,
  selectionSet,
  writeClipboardSelection,
} from '../../../core';
import { writeDOMSelectionRange } from '../../../dom/selection-writes';
import {
  type TableElement,
  TableMap,
  tableCell,
  tableClearCells,
  tableInsertRow,
  tableSerialize,
} from '../../../features/table';
import { findTableAndCellInEditor } from '../../../features/table/queries-cell';
import {
  buildGridSelection,
  clearNativeSelectionPreservingFocus,
  collectAllTableCellPaths,
  getRowEntriesFromMap,
  readActiveTableSelection,
  readAuthoredViewState,
  resolveSelectionAnchorFocusPaths,
} from './dom-utils';

function selectTableCells(
  editor: Editor,
  table: TableElement,
  path: Path,
  root?: string
) {
  const paths = collectAllTableCellPaths(table, path);
  const last = paths.at(-1);
  if (!last) return false;
  editor.tx(
    (tx) =>
      tx.setSelection(buildGridSelection(path, paths, paths[0], last, root)),
    { save: false }
  );
  clearNativeSelectionPreservingFocus(getEditableElement(editor, root));
  return true;
}

export function selectAllInTable(editor: Editor): boolean {
  const sel = selectionGet(editor);
  if (!sel) return false;
  const root =
    'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;

  if (sel.kind === 'text') {
    const found = findTableAndCellInEditor(editor, sel.anchor.path, root);
    if (!found) return false;
    const sameCell =
      sel.focus.path.length >= found.cellPath.length &&
      found.cellPath.every((seg, idx) => sel.focus.path[idx] === seg);
    if (sameCell) {
      const start = pointsStart(editor, found.cellPath, root);
      const end = pointsEnd(editor, found.cellPath, root);
      if (
        start &&
        end &&
        !(
          (pointEquals(sel.anchor, start) && pointEquals(sel.focus, end)) ||
          (pointEquals(sel.anchor, end) && pointEquals(sel.focus, start))
        )
      ) {
        editor.tx((tx) =>
          tx.setSelection({
            anchor: start,
            focus: end,
            kind: 'text',
            ...(root ? { root } : {}),
          })
        );
        return true;
      }
    }
    return selectTableCells(editor, found.table, found.tablePath, root);
  }

  const tableSel = readActiveTableSelection(editor);
  if (!tableSel) return false;
  const [table, path] = tableSel.table;
  if (tableSel.cells.length < TableMap.get(table).cellCount) {
    return selectTableCells(editor, table, path, root);
  }
  for (let depth = path.length - 1; depth > 0; depth -= 1) {
    const parent = path.slice(0, depth);
    const node = nodeGet(editor, parent, root);
    if (isElementNode(node) && node.type === 'table') {
      return selectTableCells(editor, node as TableElement, parent, root);
    }
  }
  const anchor = pointsStart(editor, [], root);
  const focus = pointsEnd(editor, [], root);
  if (!anchor || !focus) return false;
  if (!editor.state.readOnly) {
    editor.update((tx) =>
      selectionSet(tx, {
        anchor,
        focus,
        kind: 'text',
        ...(root ? { root } : {}),
      })
    );
  }
  return true;
}

export const isImeProcessKey = (event: object) =>
  Reflect.get(event, 'keyCode') === 229 || Reflect.get(event, 'which') === 229;

export function navigateTable(
  editor: Editor,
  event: Pick<KeyboardEvent, 'shiftKey'>,
  key: string
) {
  const selection = selectionGet(editor);
  const view = readActiveTableSelection(editor);
  if (!selection || !view?.cells.length) return undefined;
  const [table, path] = view.table;
  const { root, cells } = view;
  if (
    selection.kind === 'node' &&
    selection.paths.some((p) => pathEquals(path, p))
  ) {
    return undefined;
  }
  const pair = resolveSelectionAnchorFocusPaths(editor, view);
  if (!pair) return undefined;
  const [anchor, focus] = pair;
  const pick = selection.kind === 'grid' || selection.kind === 'node';

  const move = (target: Path, end = false) => {
    const pt = end
      ? pointsEnd(editor, target, root)
      : pointsStart(editor, target, root);
    if (!pt) return false;
    editor.tx(
      (tx) =>
        tx.setSelection({
          anchor: pt,
          focus: pt,
          kind: 'text',
          ...(root ? { root } : {}),
        }),
      { save: false }
    );
    const editable = getEditableElement(editor, root);
    const domSel = editable?.ownerDocument.defaultView?.getSelection();
    if (domSel?.anchorNode && editable?.contains(domSel.anchorNode)) {
      const range = resolveDOMRange(editor, { anchor: pt, focus: pt });
      if (range) writeDOMSelectionRange(domSel, range);
    }
    return true;
  };

  if (isImeProcessKey(event)) {
    if (pick || cells.length > 1) move(focus, true);
    return false;
  }
  if (key === 'Tab') {
    const step = event.shiftKey ? -1 : 1;
    let rowIndex = anchor[path.length];
    let column = anchor[path.length + 1] + step;
    while (rowIndex >= 0 && rowIndex < table.children.length) {
      const row = table.children[rowIndex];
      if (!isElementNode(row)) return undefined;
      if (column >= 0 && column < row.children.length) {
        return move([...path, rowIndex, column], event.shiftKey);
      }
      rowIndex += step;
      const next = table.children[rowIndex];
      column =
        event.shiftKey && isElementNode(next) ? next.children.length - 1 : 0;
    }
    if (event.shiftKey) return move(anchor);
    tableInsertRow(editor, { at: anchor, select: true });
    return true;
  }
  if (key === 'Enter' && pick) return move(anchor, true);
  if (key === 'Escape' && pick) return move(focus, true);
  if (key === 'ArrowLeft' && pick) return move(cells[0][1]);
  if (key === 'ArrowRight' && pick) {
    return move(cells.at(-1)?.[1] ?? focus, true);
  }
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return undefined;

  const up = key === 'ArrowUp';
  let x: number | undefined;
  if (!pick) {
    if (selection.kind !== 'text' || !rangeIsCollapsed(selection)) {
      return undefined;
    }
    const point = selection.focus;
    const edge = up
      ? pointsStart(editor, anchor, root)
      : pointsEnd(editor, anchor, root);
    if (!edge || !pathEquals(point.path.slice(0, -1), edge.path.slice(0, -1))) {
      return undefined;
    }
    const caret = Array.from(
      resolveDOMRange(editor, selection)?.getClientRects?.() ?? []
    ).findLast((r) => r.height > 0);
    const block = rangesGet(editor, point.path.slice(0, -1));
    const rects = Array.from<DOMRect>(
      block ? (resolveDOMRange(editor, block)?.getClientRects?.() ?? []) : []
    ).filter((r) => r.height > 0);
    if (caret && rects.length) {
      if (
        up
          ? caret.top > Math.min(...rects.map((r) => r.top)) + 1
          : caret.bottom < Math.max(...rects.map((r) => r.bottom)) - 1
      ) {
        return undefined;
      }
    } else if (!pointEquals(point, edge)) {
      return undefined;
    }
    x = caret?.left;
  }

  const cell = tableCell(editor, anchor);
  if (!cell) return undefined;
  const entries = getRowEntriesFromMap(
    table,
    path,
    cell.row + (up ? -1 : cell.rowSpan)
  );
  if (!entries.length) {
    const index = (path.at(-1) ?? 0) + (up ? -1 : 1);
    const outside = [...path.slice(0, -1), index];
    if (index >= 0 && nodeGet(editor, outside, root)) return move(outside, up);
    return pick && move(anchor, !up);
  }
  const hit =
    cell.colSpan > 1 && x !== undefined
      ? entries.find((e) => {
          const node = nodeGet(editor, e.path, root);
          const rect =
            node && resolveDOMNode(editor, node)?.getBoundingClientRect();
          return rect && rect.left <= x && rect.right >= x;
        })
      : null;
  const target =
    hit ??
    entries.find((e) => e.col <= cell.col && cell.col < e.col + e.colSpan);
  return target && move(target.path, up && pick);
}

export function writeSelectedCells({
  editor,
  event,
}: {
  editor: Editor;
  event: ClipboardEvent;
}) {
  if (event.defaultPrevented || !event.clipboardData) return undefined;
  const sel = selectionGet(editor);
  if (sel?.kind !== 'grid' && sel?.kind !== 'node') return undefined;
  const view = readActiveTableSelection(editor);
  if (
    !view?.cells.length ||
    (sel.kind === 'node' &&
      sel.paths.some((p) => p.length !== view.table[1].length + 2))
  ) {
    return undefined;
  }
  const cut = event.type === 'cut';
  if (
    !view.rectangular ||
    (cut &&
      (editor.state.readOnly || readAuthoredViewState(editor).authoredPreview))
  ) {
    return true;
  }
  const tsv = tableSerialize(editor, { at: sel, format: 'tsv' }) ?? '';
  writeClipboardSelection(editor, event.clipboardData);
  event.clipboardData.setData('text/plain', tsv);
  if (cut) tableClearCells(editor);
  return true;
}
