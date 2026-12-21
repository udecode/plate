import {
  type Editor,
  getPlainText,
  isElementNode,
  type Path,
  PathApi,
  PointApi,
  RangeApi,
} from '../../../core';
import { writeDOMSelectionRange } from '../../../dom';
import {
  BaseTablePlugin,
  type TableElement,
  TableMap,
} from '../../../features/table';
import {
  buildGridSelection,
  clearNativeSelectionPreservingFocus,
  collectAllTableCellPaths,
  readActiveTableSelection,
  readAuthoredViewState,
} from './dom-utils';
import { getRowEntriesFromMap } from './surface/geometry';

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
  clearNativeSelectionPreservingFocus(editor.api.dom.editable(root));
  return true;
}

export function selectAllInTable(editor: Editor): boolean {
  const sel = editor.read.selection();
  if (!sel) return false;
  const root =
    'root' in sel && typeof sel.root === 'string' ? sel.root : undefined;

  if (sel.kind === 'text') {
    const anchorPath = sel.anchor.path;
    const focusPath = sel.focus.path;
    let cellPath: Path | null = null;
    let tablePath: Path | null = null;
    for (let depth = anchorPath.length; depth >= 3; depth -= 1) {
      const prefix = anchorPath.slice(0, depth);
      const node = editor.read.node(prefix, root);
      if (
        node &&
        isElementNode(node) &&
        (node.type === 'td' ||
          node.type === 'th' ||
          node.type === 'tableCell' ||
          node.type === 'tableHeader')
      ) {
        const parentTablePath = prefix.slice(0, -2);
        const tableNode = editor.read.node(parentTablePath, root);
        if (
          tableNode &&
          isElementNode(tableNode) &&
          tableNode.type === 'table'
        ) {
          cellPath = prefix;
          tablePath = parentTablePath;
        }
        break;
      }
    }
    if (!cellPath || !tablePath) return false;
    const tableNode = editor.read.node(tablePath, root);
    if (!tableNode || !isElementNode(tableNode)) return false;

    const sameCell =
      focusPath.length >= cellPath.length &&
      cellPath.every((seg, idx) => focusPath[idx] === seg);

    if (sameCell) {
      const cellStart = editor.read.points.start(cellPath, root);
      const cellEnd = editor.read.points.end(cellPath, root);
      if (cellStart && cellEnd) {
        const isFullCell =
          (PointApi.equals(sel.anchor, cellStart) &&
            PointApi.equals(sel.focus, cellEnd)) ||
          (PointApi.equals(sel.anchor, cellEnd) &&
            PointApi.equals(sel.focus, cellStart));
        if (!isFullCell) {
          editor.tx((tx) => {
            tx.setSelection({
              anchor: cellStart,
              focus: cellEnd,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          });
          return true;
        }
      }
    }

    return selectTableCells(editor, tableNode as TableElement, tablePath, root);
  }

  const tableSel = readActiveTableSelection(editor);
  if (!tableSel) return false;
  const [table, path] = tableSel.table;
  if (tableSel.cells.length < TableMap.get(table).cellCount) {
    return selectTableCells(editor, table, path, root);
  }
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parent = path.slice(0, depth);
    const node = editor.read.node(parent, root);
    if (node && isElementNode(node) && node.type === 'table') {
      return selectTableCells(editor, node as TableElement, parent, root);
    }
  }
  const anchor = editor.read.points.start([], root);
  const focus = editor.read.points.end([], root);
  if (!anchor || !focus) return false;
  editor.update.selection.set({
    anchor,
    focus,
    kind: 'text',
    ...(root ? { root } : {}),
  });
  return true;
}

export function isImeProcessKey(event: object) {
  return (
    Reflect.get(event, 'keyCode') === 229 || Reflect.get(event, 'which') === 229
  );
}

export function navigateTable(
  editor: Editor,
  event: Pick<KeyboardEvent, 'shiftKey'>,
  key: string
) {
  const selection = editor.read.selection();
  const view = readActiveTableSelection(editor);
  if (!selection || !view || !view.cells.length) return undefined;
  const [table, path] = view.table;
  const { root, cells } = view;
  if (
    selection.kind === 'node' &&
    selection.paths.some((p) => PathApi.equals(path, p))
  ) {
    return undefined;
  }
  const anchor =
    cells.find(([node]) => editor.read.key(node, root) === view.anchor)?.[1] ??
    cells[0][1];
  const focus =
    cells.find(([node]) => editor.read.key(node, root) === view.focus)?.[1] ??
    cells.at(-1)?.[1] ??
    anchor;
  const pick = selection.kind === 'grid' || selection.kind === 'node';
  const move = (target: Path, end = false) => {
    const point = end
      ? editor.read.points.end(target, root)
      : editor.read.points.start(target, root);
    if (!point) return false;
    editor.tx(
      (tx) =>
        tx.setSelection({
          anchor: point,
          focus: point,
          kind: 'text',
          ...(root ? { root } : {}),
        }),
      { save: false }
    );
    const editable = editor.api.dom.editable(root);
    const domSelection = editable?.ownerDocument.defaultView?.getSelection();
    if (
      domSelection?.anchorNode &&
      editable?.contains(domSelection.anchorNode)
    ) {
      const range = editor.api.dom.resolveDOMRange({
        anchor: point,
        focus: point,
      });
      if (range) writeDOMSelectionRange(domSelection, range);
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
    editor
      .plugin(BaseTablePlugin)
      .update.insertRow({ at: anchor, select: true });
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
    if (selection.kind !== 'text' || !RangeApi.isCollapsed(selection)) {
      return undefined;
    }
    const point = selection.focus;
    const edge = up
      ? editor.read.points.start(anchor, root)
      : editor.read.points.end(anchor, root);
    if (
      !edge ||
      !PathApi.equals(point.path.slice(0, -1), edge.path.slice(0, -1))
    ) {
      return undefined;
    }
    const caret = Array.from(
      editor.api.dom.resolveDOMRange(selection)?.getClientRects?.() ?? []
    ).findLast((rect) => rect.height > 0);
    const block = editor.read.ranges.get(point.path.slice(0, -1));
    const rects = Array.from<DOMRect>(
      block
        ? (editor.api.dom.resolveDOMRange(block)?.getClientRects?.() ?? [])
        : []
    ).filter((rect) => rect.height > 0);
    if (caret && rects.length) {
      if (
        up
          ? caret.top > Math.min(...rects.map((rect) => rect.top)) + 1
          : caret.bottom < Math.max(...rects.map((rect) => rect.bottom)) - 1
      ) {
        return undefined;
      }
    } else if (!PointApi.equals(point, edge)) return undefined;
    x = caret?.left;
  }
  const cell = editor.plugin(BaseTablePlugin).api.cell(anchor);
  if (!cell) return undefined;
  const targetRow = cell.row + (up ? -1 : cell.rowSpan);
  const entries = getRowEntriesFromMap(table, path, targetRow);
  if (!entries.length) {
    const index = (path.at(-1) ?? 0) + (up ? -1 : 1);
    const outside = [...path.slice(0, -1), index];
    if (index >= 0 && editor.read.node(outside, root)) {
      return move(outside, up);
    }
    return pick && move(anchor, !up);
  }
  const hit =
    cell.colSpan > 1 && x !== undefined
      ? entries.find((entry) => {
          const node = editor.read.node(entry.path, root);
          const rect =
            node &&
            editor.api.dom.resolveDOMNode(node)?.getBoundingClientRect();
          return rect && x !== undefined && rect.left <= x && rect.right >= x;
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
  const selection = editor.read.selection();
  if (selection?.kind !== 'grid' && selection?.kind !== 'node') {
    return undefined;
  }
  const view = readActiveTableSelection(editor);
  if (
    !view ||
    !view.cells.length ||
    (selection.kind === 'node' &&
      selection.paths.some((p) => p.length !== view.table[1].length + 2))
  ) {
    return undefined;
  }
  const cut = event.type === 'cut';
  if (
    !view.rectangular ||
    (cut &&
      (editor.read.view.isReadOnly() ||
        readAuthoredViewState(editor).authoredPreview))
  ) {
    return true;
  }
  const { minRow, maxRow, minCol, maxCol } = view.bounds;
  const map = TableMap.get(view.table[0]);
  const allCells = view.table[0].children.flatMap((row) =>
    isElementNode(row) ? row.children : []
  );
  const lines: string[] = [];
  for (let r = minRow; r <= maxRow; r++) {
    const fields: string[] = [];
    for (let c = minCol; c <= maxCol; c++) {
      const ordinal = map.ordinalAt(r, c);
      const cell =
        ordinal >= 0 &&
        map.cellRows[ordinal] === r &&
        map.cellCols[ordinal] === c
          ? allCells[ordinal]
          : null;
      const text =
        cell && isElementNode(cell) ? getPlainText(cell.children) : '';
      fields.push(
        /^"|[\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
      );
    }
    lines.push(fields.join('\t'));
  }
  editor.api.dom.clipboard.writeSelection(event.clipboardData);
  event.clipboardData.setData('text/plain', `${lines.join('\n')}\n`);
  if (cut) editor.plugin(BaseTablePlugin).update.clearCells();
  return true;
}
