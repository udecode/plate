import {
  blockOf,
  blocksIn,
  chainAt,
  copySlice,
  type Editor,
  elementOf,
  isCollapsed,
  type NodeKey,
  point,
  rangeOf,
  select,
  selectionOf,
  span,
} from '../../../core';
import {
  mountedOf,
  resolveDOMNode,
  writeDataTransferFragment,
} from '../../../dom';
import {
  openTableGrid,
  tableCell,
  tableClearCells,
  tableInsertRow,
  tableSerialize,
} from '../../../features/table';
import {
  collectGridCellsInRect,
  findCellSlotInGrid,
  tableAndCellAtPoint,
} from '../../../features/table/grid';
import {
  caretPointForKey,
  caretPointForRoot,
  pointEquals,
  preserveTableEditorFocus,
  readActiveTableSelection,
  readAuthoredViewState,
} from './dom-utils';

function selectTableCells(
  editor: Editor,
  tableKey: NodeKey,
  root?: string
): boolean {
  const grid = openTableGrid(editor, tableKey);
  if (!grid || grid.rows === 0 || grid.columns === 0) return false;
  const slots = collectGridCellsInRect(
    grid,
    0,
    grid.rows - 1,
    0,
    grid.columns - 1
  );
  const first = slots[0];
  const last = slots.at(-1);
  if (!first || !last) return false;
  editor.update(
    (tx) =>
      select(tx, {
        anchor: first.key,
        focus: last.key,
        kind: 'grid',
        table: tableKey,
      }),
    { save: false }
  );
  preserveTableEditorFocus(editor, root);
  return true;
}

export function selectAllInTable(editor: Editor): boolean {
  const sel = selectionOf(editor);
  if (!sel) return false;
  const range = rangeOf(sel);

  if (sel.kind === 'text' && range) {
    const startHit = tableAndCellAtPoint(editor, range.anchor);
    if (!startHit) return false;
    const endHit = tableAndCellAtPoint(editor, range.focus);
    if (endHit && startHit.cell.key === endHit.cell.key) {
      const start = caretPointForKey(editor, startHit.cell.key, false);
      const end = caretPointForKey(editor, startHit.cell.key, true);
      if (
        start &&
        end &&
        !(
          (pointEquals(range.anchor, start) && pointEquals(range.focus, end)) ||
          (pointEquals(range.anchor, end) && pointEquals(range.focus, start))
        )
      ) {
        editor.update((tx) => select(tx, { anchor: start, focus: end }));
        return true;
      }
    }
    return selectTableCells(editor, startHit.table.key, startHit.table.root);
  }

  const tableSel = readActiveTableSelection(editor);
  if (!tableSel) return false;
  const grid = openTableGrid(editor, tableSel.tableKey);
  if (!grid) return false;
  const allSlots = collectGridCellsInRect(
    grid,
    0,
    grid.rows - 1,
    0,
    grid.columns - 1
  );
  if (tableSel.cells.length < allSlots.length) {
    return selectTableCells(editor, tableSel.tableKey, tableSel.root);
  }
  const tableBlock = elementOf(editor, tableSel.tableKey);
  if (tableBlock) {
    const chain = chainAt(editor, point(tableBlock.at, tableBlock.root));
    let enclosing: (typeof chain)[number] | undefined;
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const candidate = chain[i];
      if (
        candidate.node.type === 'table' &&
        candidate.key !== tableSel.tableKey
      ) {
        enclosing = candidate;
        break;
      }
    }
    if (enclosing) {
      return selectTableCells(editor, enclosing.key, enclosing.root);
    }
  }
  const anchor = caretPointForRoot(editor, false, tableSel.root);
  const focus = caretPointForRoot(editor, true, tableSel.root);
  if (!anchor || !focus) return false;
  if (!editor.readOnly) {
    editor.update((tx) => select(tx, { anchor, focus }));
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
  const selection = selectionOf(editor);
  const view = readActiveTableSelection(editor);
  if (!selection || !view?.cells.length) return undefined;
  const { anchor: anchorKey, cells, focus: focusKey, root, tableKey } = view;
  if (selection.kind === 'node' && selection.keys.includes(tableKey)) {
    return undefined;
  }
  const pick = selection.kind === 'grid' || selection.kind === 'node';

  const move = (targetKey: NodeKey, end = false) => {
    const pt = caretPointForKey(editor, targetKey, end);
    if (!pt) return false;
    editor.update((tx) => select(tx, pt), { save: false });
    mountedOf(editor, root ? { root } : undefined)?.view.flush();
    return true;
  };

  if (isImeProcessKey(event)) {
    if (pick || cells.length > 1) move(focusKey, true);
    return false;
  }
  if (key === 'Tab') {
    const grid = openTableGrid(editor, tableKey);
    if (!grid) return undefined;
    const slots = collectGridCellsInRect(
      grid,
      0,
      grid.rows - 1,
      0,
      grid.columns - 1
    );
    const idx = slots.findIndex((s) => s.key === anchorKey);
    if (idx === -1) return undefined;
    const step = event.shiftKey ? -1 : 1;
    const nextSlot = slots[idx + step];
    if (nextSlot) return move(nextSlot.key, event.shiftKey);
    if (event.shiftKey) return move(anchorKey);
    tableInsertRow(editor, { at: anchorKey, select: true });
    return true;
  }
  if (key === 'Enter' && pick) return move(anchorKey, true);
  if (key === 'Escape' && pick) return move(focusKey, true);
  if (key === 'ArrowLeft' && pick) return move(cells[0][1]);
  if (key === 'ArrowRight' && pick) {
    return move(cells.at(-1)?.[1] ?? focusKey, true);
  }
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return undefined;

  const up = key === 'ArrowUp';
  let x: number | undefined;
  if (!pick) {
    if (selection.kind !== 'text' || !isCollapsed(selection.range)) {
      return undefined;
    }
    const focusPt = selection.range.focus;
    const edge = caretPointForKey(editor, anchorKey, !up);
    const focusBlock = blockOf(editor, focusPt);
    const edgeBlock = edge ? blockOf(editor, edge) : null;
    if (
      !edge ||
      !focusBlock ||
      !edgeBlock ||
      focusBlock.key !== edgeBlock.key
    ) {
      return undefined;
    }
    const mounted = mountedOf(editor, root ? { root } : undefined);
    const caretRects = mounted
      ? mounted.view.rects(selection.range).filter((r) => r.height > 0)
      : [];
    const caret = caretRects.at(-1);
    const blockSpan = span(focusBlock.start, focusBlock.end, focusBlock.root);
    const rects = mounted
      ? mounted.view.rects(blockSpan).filter((r) => r.height > 0)
      : [];
    if (caret && rects.length) {
      if (
        up
          ? caret.top > Math.min(...rects.map((r) => r.top)) + 1
          : caret.bottom < Math.max(...rects.map((r) => r.bottom)) - 1
      ) {
        return undefined;
      }
    } else if (!pointEquals(focusPt, edge)) {
      return undefined;
    }
    x = caret?.left;
  }

  const cell = tableCell(editor, anchorKey);
  const grid = openTableGrid(editor, tableKey);
  if (!cell || !grid) return undefined;
  const targetRow = cell.row + (up ? -1 : cell.rowSpan);
  if (targetRow < 0 || targetRow >= grid.rows) {
    const tableBlock = elementOf(editor, tableKey);
    if (tableBlock) {
      const docSize = editor.state.doc.size(tableBlock.root);
      const outside = up
        ? blocksIn(editor, span(0, tableBlock.at, tableBlock.root)).at(-1)
        : blocksIn(
            editor,
            span(tableBlock.end + 1, docSize, tableBlock.root)
          )[0];
      if (outside) {
        const pt = point(up ? outside.end : outside.start, outside.root);
        editor.update((tx) => select(tx, pt), { save: false });
        mountedOf(editor, root ? { root } : undefined)?.view.flush();
        return true;
      }
    }
    return pick && move(anchorKey, !up);
  }
  const entries = collectGridCellsInRect(
    grid,
    targetRow,
    targetRow,
    0,
    grid.columns - 1
  );
  const hit =
    cell.colSpan > 1 && x !== undefined
      ? entries.find((e) => {
          const rect = resolveDOMNode(editor, e.key)?.getBoundingClientRect();
          return rect && rect.left <= x && rect.right >= x;
        })
      : null;
  const target =
    hit ??
    entries.find((e) => e.col <= cell.col && cell.col < e.col + e.colSpan);
  return target && move(target.key, up && pick);
}

export function writeSelectedCells({
  editor,
  event,
}: Readonly<{
  editor: Editor;
  event: ClipboardEvent;
}>): boolean | undefined {
  if (event.defaultPrevented || !event.clipboardData) return undefined;
  const sel = selectionOf(editor);
  if (sel?.kind !== 'grid' && sel?.kind !== 'node') return undefined;
  const view = readActiveTableSelection(editor);
  if (!view?.cells.length) return undefined;
  if (sel.kind === 'node') {
    const grid = openTableGrid(editor, view.tableKey);
    if (!grid || sel.keys.some((k) => !findCellSlotInGrid(grid, k))) {
      return undefined;
    }
  }
  const cut = event.type === 'cut';
  if (
    !view.rectangular ||
    (cut && (editor.readOnly || readAuthoredViewState(editor).authoredPreview))
  ) {
    return true;
  }
  const tsv =
    tableSerialize(editor, {
      ...(view.cells.length === 1 ? { at: view.anchor } : {}),
      format: 'tsv',
    }) ?? '';
  const tableBlock = elementOf(editor, view.tableKey);
  if (tableBlock) {
    const slice = copySlice(
      editor,
      span(tableBlock.at, tableBlock.end + 1, tableBlock.root)
    );
    writeDataTransferFragment(editor, event.clipboardData, slice);
  }
  event.clipboardData.setData('text/plain', tsv);
  if (cut) tableClearCells(editor);
  return true;
}
