import {
  type Editor,
  type NodeKey,
  setProps,
  type Span,
  type Transaction,
} from '../../core';
import { computeTableLockState, tableSelectionAt } from './queries';
import { openTableGrid } from './table-map';
import type {
  BorderDirection,
  BorderOptions,
  TableBorderState,
  TableBorderStates,
  TableCellBorder,
  TableCellElement,
  TableResolvedCellBorder,
  TableResolvedCellBorders,
} from './types';

const DEFAULT_BORDER: TableResolvedCellBorder = Object.freeze({
  color: 'currentColor',
  style: 'solid',
  width: 1,
});

const resolveSide = (
  side: TableCellBorder | undefined
): TableResolvedCellBorder => ({
  color: side?.color ?? DEFAULT_BORDER.color,
  style: side?.style ?? DEFAULT_BORDER.style,
  width: side?.width ?? DEFAULT_BORDER.width,
});

export function resolveCellBorders(
  cell: TableCellElement,
  row: number,
  col: number
): TableResolvedCellBorders {
  const b = cell.borders;
  return {
    bottom: resolveSide(b?.bottom),
    ...(col === 0 || b?.left ? { left: resolveSide(b?.left) } : {}),
    right: resolveSide(b?.right),
    ...(row === 0 || b?.top ? { top: resolveSide(b?.top) } : {}),
  };
}

const isBorderVisible = (side: TableCellBorder | undefined): boolean =>
  side ? (side.width ?? 1) > 0 && side.style !== 'none' : true;

export function readTableBorderStates(
  editor: Editor,
  at?: NodeKey | Span
): TableBorderStates | null {
  const sel = tableSelectionAt(editor, at);
  if (!sel || sel.cells.length === 0) return null;
  const check = (dir: BorderDirection): TableBorderState => {
    let on = 0;
    let off = 0;
    for (const [cell] of sel.cells) {
      if (isBorderVisible(cell.borders?.[dir])) on += 1;
      else off += 1;
    }
    if (on > 0 && off > 0) return 'mixed';
    return on > 0;
  };
  const top = check('top');
  const bottom = check('bottom');
  const left = check('left');
  const right = check('right');
  const allOn =
    top === true && bottom === true && left === true && right === true;
  const allOff =
    top === false && bottom === false && left === false && right === false;
  return {
    bottom,
    left,
    none: allOff ? true : allOn ? false : 'mixed',
    outer: allOn ? true : allOff ? false : 'mixed',
    right,
    top,
  };
}

export function writeBordersTx(
  tx: Transaction,
  editor: Editor,
  options: BorderOptions
): boolean {
  const sel = tableSelectionAt(editor, options.at);
  if (!sel || sel.cells.length === 0) return false;
  const locks = computeTableLockState(editor, { at: options.at });
  const borderLocked =
    options.border === 'top'
      ? locks.borderTopLocked
      : options.border === 'bottom'
        ? locks.borderBottomLocked
        : options.border === 'left'
          ? locks.borderLeftLocked
          : options.border === 'right'
            ? locks.borderRightLocked
            : options.border === 'outer'
              ? locks.borderOuterLocked
              : locks.borderNoneLocked;
  if (borderLocked) tx.refuse('locked');
  const grid = openTableGrid(tx, sel.tableKey);
  if (!grid) return false;

  const { bounds } = sel;
  for (const [cell, cellKey] of sel.cells) {
    const next: Record<string, TableCellBorder> = { ...cell.borders };
    if (options.border === 'all') {
      next.top = options.value;
      next.bottom = options.value;
      next.left = options.value;
      next.right = options.value;
    } else if (options.border === 'outer') {
      let row = bounds.minRow;
      let col = bounds.minCol;
      let rowSpan = 1;
      let colSpan = 1;
      let found = false;
      for (let r = bounds.minRow; r <= bounds.maxRow && !found; r += 1) {
        for (let c = bounds.minCol; c <= bounds.maxCol; c += 1) {
          const slot = grid.cell(r, c);
          if (slot?.key === cellKey) {
            ({ row, column: col, rowSpan, colSpan } = slot);
            found = true;
            break;
          }
        }
      }
      if (row === bounds.minRow) next.top = options.value;
      if (row + rowSpan - 1 === bounds.maxRow) next.bottom = options.value;
      if (col === bounds.minCol) next.left = options.value;
      if (col + colSpan - 1 === bounds.maxCol) next.right = options.value;
    } else {
      next[options.border] = options.value;
    }
    setProps(tx, cellKey, { borders: next });
  }
  return true;
}

export function toggleBordersTx(
  tx: Transaction,
  editor: Editor,
  options: Readonly<{
    at?: NodeKey | Span;
    border: BorderDirection | 'none' | 'outer';
  }>
): boolean {
  const states = readTableBorderStates(editor, options.at);
  if (!states) return false;
  if (options.border === 'none') {
    const off: TableCellBorder = { style: 'none', width: 0 };
    return writeBordersTx(tx, editor, {
      at: options.at,
      border: 'all',
      value: states.none === true ? { style: 'solid', width: 1 } : off,
    });
  }
  const current = states[options.border];
  const nextVal: TableCellBorder =
    current === true
      ? { style: 'none', width: 0 }
      : { style: 'solid', width: 1 };
  return writeBordersTx(tx, editor, {
    at: options.at,
    border: options.border,
    value: nextVal,
  });
}
