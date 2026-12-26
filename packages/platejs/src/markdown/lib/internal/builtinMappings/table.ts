import {
  type Descendant,
  type ElementNode,
  isElementNode,
} from '../../../../core';
import type { RootContent, TableCell, TableRow } from '../../mdast';
import { PLUGINS } from '../markdownHost';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
} from '../markdownNodeMapping';
import { withPreservedMarkdownProperties } from '../markdownPreservedProperties';
import type { MappingCollector } from './helpers';

const MAX_MERGED_EMPTY_CELLS = 500;

type TableMdNode = Extract<RootContent, { type: 'table' }>;

const getSpanInt = (node: ElementNode, key: 'colSpan' | 'rowSpan'): number => {
  const raw = (node as Record<string, unknown>)[key];
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;
};

type TableGridSlot = Readonly<{
  cellIndex: number;
  col: number;
  row: number;
}>;

const compileDetachedTableGrid = (
  table: ElementNode,
  maxEmptyCells: number
):
  | Readonly<{ kind: 'plain' }>
  | Readonly<{
      grid: Readonly<{
        slots: Array<Array<TableGridSlot | undefined>>;
        width: number;
      }>;
      kind: 'merged';
    }>
  | Readonly<{ kind: 'too-large' }> => {
  const rows = table.children.filter((c): c is ElementNode => isElementNode(c));
  let hasMerged = false;
  for (const row of rows) {
    for (const cell of row.children) {
      if (
        isElementNode(cell) &&
        (getSpanInt(cell, 'colSpan') > 1 || getSpanInt(cell, 'rowSpan') > 1)
      ) {
        hasMerged = true;
        break;
      }
    }
    if (hasMerged) break;
  }
  if (!hasMerged) return { kind: 'plain' };

  const slots: Array<Array<TableGridSlot | undefined>> = rows.map(() => []);
  let width = 0;
  let emptyCells = 0;

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    let col = 0;
    for (let cellIndex = 0; cellIndex < row.children.length; cellIndex += 1) {
      const cell = row.children[cellIndex];
      if (!isElementNode(cell)) continue;
      while (slots[r][col] !== undefined) col += 1;
      const colSpan = getSpanInt(cell, 'colSpan');
      const rowSpan = getSpanInt(cell, 'rowSpan');
      const anchor: TableGridSlot = { cellIndex, col, row: r };
      for (let dr = 0; dr < rowSpan; dr += 1) {
        const targetRow = r + dr;
        if (targetRow >= rows.length) break;
        for (let dc = 0; dc < colSpan; dc += 1) {
          if (dr !== 0 || dc !== 0) {
            emptyCells += 1;
            if (emptyCells > maxEmptyCells) return { kind: 'too-large' };
          }
          slots[targetRow][col + dc] = anchor;
        }
      }
      if (col + colSpan > width) width = col + colSpan;
      col += colSpan;
    }
  }
  for (let r = 0; r < rows.length; r += 1) {
    for (let c = 0; c < width; c += 1) {
      if (slots[r][c] === undefined) {
        emptyCells += 1;
        if (emptyCells > maxEmptyCells) return { kind: 'too-large' };
      }
    }
  }
  return { grid: { slots, width }, kind: 'merged' };
};

export const registerTableMappings = (collector: MappingCollector) => {
  const { has, pushElement, typeOf } = collector;

  if (has(PLUGINS.tableCell)) {
    const type = typeOf(PLUGINS.tableCell) ?? 'tableCell';
    pushElement(
      PLUGINS.tableCell,
      type,
      ['header', 'colSpan', 'rowSpan', 'background'],
      {
        encode: ({
          encodeLine,
          node,
          path,
          preserve,
        }: MarkdownEncodeContext<ElementNode>) => {
          if (getSpanInt(node, 'colSpan') === 1) preserve('colSpan');
          if (getSpanInt(node, 'rowSpan') === 1) preserve('rowSpan');
          if ((path.at(-2) === 0) === (node.header === true)) {
            preserve('header');
          }
          return { children: encodeLine(node.children), type: 'tableCell' };
        },
      }
    );
  }

  if (has(PLUGINS.tableRow)) {
    const type = typeOf(PLUGINS.tableRow) ?? 'tableRow';
    pushElement(PLUGINS.tableRow, type, ['height'], {
      encode: ({
        encode,
        node,
        refuse,
      }: MarkdownEncodeContext<ElementNode>) => {
        const children = encode(node.children);
        if (
          !children.every(
            (child): child is TableCell => child.type === 'tableCell'
          )
        ) {
          throw new Error('Markdown table rows can only contain table cells.');
        }
        if (children.length !== node.children.length) {
          return refuse(
            'Markdown table row contains a cell it cannot represent.'
          );
        }
        return { children, type: 'tableRow' };
      },
    });
  }

  if (has(PLUGINS.table)) {
    const type = typeOf(PLUGINS.table) ?? 'table';
    pushElement(PLUGINS.table, type, ['colSizes'], {
      decode: ({
        decodeLine,
        marks,
        node,
        registry,
        report,
        schema: formatSchema,
      }: MarkdownDecodeContext<TableMdNode>) => {
        const cellType = registry.type(PLUGINS.tableCell);
        const paragraphType = registry.type(PLUGINS.paragraph);
        const rowType = registry.type(PLUGINS.tableRow);

        if (!cellType || !paragraphType || !rowType) {
          throw new Error(
            'Table Markdown decoding requires table cells, table rows, and paragraphs.'
          );
        }
        const columnAligns = node.align ?? [];
        let omittedAlign = false;
        const applyColumnAlign = (
          blocks: readonly Descendant[],
          colIndex: number
        ): Descendant[] => {
          const align = columnAligns[colIndex];
          if (align !== 'left' && align !== 'center' && align !== 'right') {
            return [...blocks];
          }
          return blocks.map((block) => {
            if (!isElementNode(block)) return block;
            const prop = formatSchema.property({
              key: 'textAlign',
              placement: 'element',
              type: block.type,
            });
            if (!prop) {
              omittedAlign = true;
              return block;
            }
            return Reflect.get(block, 'textAlign') === undefined
              ? { ...block, textAlign: align }
              : block;
          });
        };

        const width = Math.max(
          0,
          ...node.children.map((row) => row.children.length)
        );
        const emptyCell = (rowIndex: number, colIndex: number) => ({
          children: applyColumnAlign(
            [{ children: [{ text: '' }], type: paragraphType }],
            colIndex
          ),
          ...(rowIndex === 0 ? { header: true } : {}),
          type: cellType,
        });
        const rows = node.children.map((row, rowIndex) => ({
          children: [
            ...row.children.map((cell, colIndex) => {
              const children = decodeLine(cell.children, marks);
              return children.length > 0
                ? {
                    children: applyColumnAlign(children, colIndex),
                    ...(rowIndex === 0 ? { header: true } : {}),
                    type: cellType,
                  }
                : emptyCell(rowIndex, colIndex);
            }),
            ...Array.from(
              { length: width - row.children.length },
              (_, offset) => emptyCell(rowIndex, row.children.length + offset)
            ),
          ],
          type: rowType,
        }));

        if (omittedAlign) {
          report({
            key: 'align',
            message:
              'Markdown table column alignment was omitted because the installed schema does not support textAlign on all column blocks.',
          });
        }

        return { children: rows, type };
      },
      encode: ({
        encode,
        node,
        refuse,
      }: MarkdownEncodeContext<ElementNode>) => {
        const layout = compileDetachedTableGrid(node, MAX_MERGED_EMPTY_CELLS);
        if (layout.kind === 'too-large') {
          return refuse(
            `Markdown table would need more than ${MAX_MERGED_EMPTY_CELLS} empty cells to write its merged cells.`
          );
        }

        const rows = node.children.filter((child): child is ElementNode =>
          isElementNode(child)
        );
        const colCount =
          layout.kind === 'merged'
            ? layout.grid.width
            : Math.max(0, ...rows.map((row) => row.children.length));
        const columnAlign: Array<'center' | 'left' | 'right' | null> =
          Array.from({ length: colCount }, () => null);
        const preservedAlignBlocks: ElementNode[] = [];

        for (let col = 0; col < colCount; col += 1) {
          let uniform: 'center' | 'left' | 'right' | null | undefined;
          const blocksToPreserve: ElementNode[] = [];
          let eligible = true;

          for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
            const row = rows[rowIndex];
            let candidate: Descendant | undefined;
            if (layout.kind === 'merged') {
              const anchor = layout.grid.slots[rowIndex]?.[col];
              if (!anchor || anchor.row !== rowIndex || anchor.col !== col) {
                continue;
              }
              candidate = row.children[anchor.cellIndex];
              if (!isElementNode(candidate)) {
                eligible = false;
                break;
              }
            } else {
              candidate = row.children[col];
              if (!isElementNode(candidate)) continue;
            }
            const cell = candidate;
            for (const child of cell.children) {
              if (!isElementNode(child)) continue;
              const align = Reflect.get(child, 'textAlign');
              if (align !== 'left' && align !== 'center' && align !== 'right') {
                eligible = false;
                break;
              }
              if (uniform === undefined) uniform = align;
              else if (uniform !== align) {
                eligible = false;
                break;
              }
              blocksToPreserve.push(child);
            }
            if (!eligible) break;
          }

          if (eligible && uniform && blocksToPreserve.length > 0) {
            columnAlign[col] = uniform;
            preservedAlignBlocks.push(...blocksToPreserve);
          }
        }

        const children = withPreservedMarkdownProperties(
          preservedAlignBlocks,
          'textAlign',
          () => encode(node.children)
        );
        if (
          !children.every(
            (child): child is TableRow => child.type === 'tableRow'
          )
        ) {
          throw new Error('Markdown tables can only contain table rows.');
        }
        if (children.length !== node.children.length) {
          return refuse('Markdown table contains a row it cannot represent.');
        }

        return {
          ...(columnAlign.some(Boolean) ? { align: columnAlign } : {}),
          children:
            layout.kind === 'merged'
              ? children.map((row, rowIndex) => ({
                  ...row,
                  children: layout.grid.slots[rowIndex].map((anchor, col) =>
                    anchor?.row === rowIndex && anchor.col === col
                      ? row.children[anchor.cellIndex]
                      : { children: [], type: 'tableCell' as const }
                  ),
                }))
              : children,
          type: 'table',
        };
      },
      node: 'table',
    });
  }
};
