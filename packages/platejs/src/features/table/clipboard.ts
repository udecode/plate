// What leaves a table and what comes into one: copied cells, and the text formats.
import {
  type Editor,
  type EditorState,
  elementOf,
  isElementNode,
  replace,
  type Slice,
  sliceOf,
  textOf,
  type Transaction,
} from '../../core';
import { withoutIds } from '../../kernel/model/slice';
import { isMerged, range, slotOf, slotsOfRow } from '../../kernel/model/table';
import { areaAt, blocksOf, editArea, openTableGrid } from './queries';
import { createEmptyCell, getTableRows, isCellElement } from './table-map';
import type { TableSerializeFormat, TableTargetOptions } from './types';

/** What a copy of more than one selected cell holds: a table of them. */
export function copyCells(state: EditorState): Slice | null {
  const area = areaAt(state);
  if (!area || area.slots.length < 2) return null;
  const { bounds, grid, rowType } = area;
  const children = range(bounds.minRow, bounds.maxRow).flatMap((row) => {
    const cells = blocksOf(state, slotsOfRow(grid, row, bounds));
    const nodes = withoutIds(cells.map(({ node }) => node));
    return nodes.length ? { children: nodes, type: rowType } : [];
  });
  return sliceOf([{ children, type: 'table' }]);
}
/** Puts the cells of a copied table in the place of others, from the first selected one on. The table grows to fit. */
export function pasteSlice(tx: Transaction, { value }: Slice): boolean {
  const [source] = value.children;
  if (!isElementNode(source) || source.type !== 'table') return false;
  const area = areaAt(tx);
  const rows = getTableRows(source).map((row) =>
    row.children.filter(isCellElement)
  );
  if (!area || !rows.length) return false;
  const { minCol, minRow } = area.bounds;
  const live = () =>
    openTableGrid(tx, area.table.key) ?? tx.refuse('invalid-point');
  const grow = (axis: 'column' | 'row', size: number, more: number) => {
    if (more > 0) live().plan(axis, 'insert', size, more).apply(tx);
  };
  const { columns, rows: height } = area.grid;
  const widest = Math.max(...rows.map((row) => row.length));
  grow('row', height, minRow + rows.length - height);
  grow('column', columns, minCol + widest - columns);
  const places = rows.flatMap((cells, r) =>
    cells.map(({ children }, c) => [children, minRow + r, minCol + c] as const)
  );
  for (const [, row, col] of places) {
    const slot = slotOf(live().cell(row, col));
    if (slot && isMerged(slot)) live().split(slot.key).apply(tx);
  }
  const grid = live();
  for (const [nodes, row, col] of places.reverse()) {
    const slot = grid.cell(row, col);
    const cell = slot && elementOf(tx, slot.key);
    if (cell) replace(tx, cell.start, cell.end, cell.root, withoutIds(nodes));
  }
  return true;
}
/** Pastes tabular clipboard data into the active table selection in `editor`. */
export const tablePasteCells = (
  editor: Editor,
  input: Readonly<{ getData: (format: string) => string }>
): boolean => {
  const text = input.getData('text/plain');
  const lines = text.replaceAll(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  return (
    /[\t\n]/.test(text) &&
    editArea(editor, undefined, (tx, { cellType, rowType }) => {
      const cellsOf = (line: string) =>
        line.split('\t').map((each) => createEmptyCell(each, cellType));
      const children = lines.map((line) => ({
        children: cellsOf(line),
        type: rowType,
      }));
      return pasteSlice(tx, sliceOf([{ children, type: 'table' }]));
    })
  );
};
const escapeMarkdown = (value: string) =>
  value
    .replace(/(\\*)\|/g, (_, slashes: string) => `${slashes + slashes}\\|`)
    .replace(/<(?=[!/A-Za-z?])/g, '&lt;')
    .replace(/\r\n?|\n/g, '<br>');
const DIVIDERS = { center: ':---:', left: ':---', right: '---:' };
/** Serializes the targeted table or selected table cells in `editor` to `csv`, `tsv`, or `markdown`. */
export function tableSerialize(
  editor: Editor,
  { at, format }: TableTargetOptions & { format: TableSerializeFormat }
): string | null {
  if (!['csv', 'markdown', 'tsv'].includes(format)) {
    throw new TypeError(`Unknown table format '${format}'.`);
  }
  const area = areaAt(editor, at);
  if (!area?.rectangular) return null;
  const { bounds, grid, slots } = area;
  // A caret in a cell stands for the whole table.
  const isPart = typeof at === 'string' || slots.length > 1;
  const { maxCol, maxRow, minCol, minRow } = isPart
    ? bounds
    : { maxCol: grid.columns - 1, maxRow: grid.rows - 1, minCol: 0, minRow: 0 };
  const cells = range(minRow, maxRow).map((row) =>
    range(minCol, maxCol).map((col) => {
      const cell = grid.cell(row, col);
      const isOwn = cell?.row === row && cell.column === col;
      return isOwn ? elementOf(editor, cell.key) : null;
    })
  );
  const texts = cells.map((row) =>
    row.map((cell) => (cell ? textOf(editor, cell.key) : ''))
  );
  if (format === 'markdown') {
    const lines = texts.map((row) => row.map(escapeMarkdown));
    const dividers = lines[0].map((_, c) => {
      const blocks = cells.flatMap((row) => row[c]?.node.children ?? []);
      const aligns = blocks.filter(isElementNode).map((each) => each.textAlign);
      const [align, ...others] = new Set(aligns);
      const divider = DIVIDERS[align as keyof typeof DIVIDERS];
      return (!others.length && divider) || '---';
    });
    lines.splice(1, 0, dividers);
    return lines.map((line) => `| ${line.join(' | ')} |`).join('\n');
  }
  const isCsv = format === 'csv';
  const quoted = isCsv ? /[",\r\n]/ : /^"|[\t\r\n]/;
  const quote = (text: string) =>
    quoted.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  const lines = texts.map((row) => row.map(quote).join(isCsv ? ',' : '\t'));
  return isCsv ? lines.join('\r\n') : `${lines.join('\n')}\n`;
}
