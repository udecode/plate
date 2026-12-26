import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from '../../core';
import {
  getColSpan,
  getRowSpan,
  isTableRowNode,
  MAX_TABLE_SPAN,
  TableMap,
  withSpans,
} from './table-map';
import type { TableRect } from './types';

export function prepareTablePaste(
  slice: { readonly content: readonly Descendant[] },
  options: {
    createCell: () => ElementNode;
    createRow: () => ElementNode;
    isVoid?: (node: ElementNode) => boolean;
    maxHeight?: number;
    maxWidth?: number;
    tableType: string;
  }
) {
  const table = slice.content[0];
  if (!isElementNode(table) || table.type !== options.tableType) return null;
  const rows = table.children.filter(isTableRowNode);
  if (!rows.length || rows.length !== table.children.length) return null;
  let height = rows.length;
  const normalized: ElementNode[] = rows.map((row, r) => ({
    ...row,
    children: row.children.map((cell) => {
      if (!isElementNode(cell)) return cell;
      const rs = getRowSpan(cell);
      if (rs <= 32) height = Math.max(height, r + rs);
      return withSpans(cell, rs, Math.min(MAX_TABLE_SPAN, getColSpan(cell)));
    }),
  }));
  height = Math.min(height, options.maxHeight ?? height);
  while (normalized.length < height) {
    normalized.push({ ...options.createRow(), children: [] });
  }
  const normTable = { ...table, children: normalized };
  const map = TableMap.compute(normTable);
  if (!map.width) return null;
  const width = Math.min(map.width, options.maxWidth ?? map.width);
  const hasContent = (n: Descendant): boolean =>
    isTextNode(n)
      ? !!n.text
      : !!options.isVoid?.(n) || n.children.some(hasContent);
  let cropped = false;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    if (map.cellRows[ord] >= height || map.cellCols[ord] >= width) {
      const node = map.cellNode(normTable, ord);
      if (node && hasContent(node)) {
        cropped = true;
        break;
      }
    }
  }
  const cells: ElementNode[] = [];
  const copies = new Map<number, number>();
  const slots = Array.from({ length: height }, (_, r) =>
    Array.from({ length: width }, (__, c) => {
      const id = map.ordinalAt(r, c);
      if (id < 0) return cells.push(options.createCell()) - 1;
      let index = copies.get(id);
      if (index === undefined) {
        index =
          cells.push(map.cellNode(normTable, id) ?? options.createCell()) - 1;
        copies.set(id, index);
      }
      return index;
    })
  );
  return { cells, cropped, height, slots, width };
}

export function planPreparedTablePaste(
  map: TableMap,
  tablePath: Path,
  source: NonNullable<ReturnType<typeof prepareTablePaste>>,
  rect: TableRect
) {
  const placementGroups: Array<{
    placements: Array<{ at: Path; sourceIndex: number }>;
  }> = [];
  const reset = new Map<number, number[]>();
  const touched = new Set<number>();
  for (let r = rect.startRow; r < rect.endRow; r += source.height) {
    for (let c = rect.startCol; c < rect.endCol; c += source.width) {
      const placements: Array<{ at: Path; sourceIndex: number }> = [];
      for (let y = 0; y < source.height && r + y < rect.endRow; y += 1) {
        for (let x = 0; x < source.width && c + x < rect.endCol; x += 1) {
          const row = r + y;
          const col = c + x;
          placements.push({
            at: [...tablePath, row, col],
            sourceIndex: source.slots[y][x],
          });
          const ord = map.ordinalAt(row, col);
          if (ord < 0 || touched.has(ord)) continue;
          const cs = map.cellColSpans[ord];
          const rs = map.cellRowSpans[ord];
          if (cs === 1 && rs === 1) continue;
          touched.add(ord);
          const cr = map.cellRows[ord];
          const cc = map.cellCols[ord];
          for (let i = cr; i < cr + rs; i += 1) {
            for (let j = cc; j < cc + cs; j += 1) {
              if (
                i >= rect.startRow &&
                i < rect.endRow &&
                j >= rect.startCol &&
                j < rect.endCol
              ) {
                continue;
              }
              const cols = reset.get(i) ?? [];
              cols.push(j);
              reset.set(i, cols);
            }
          }
        }
      }
      placementGroups.push({ placements });
    }
  }
  return {
    operations: Array.from(reset, ([row, columns]) => ({
      columns,
      path: [...tablePath, row],
    })),
    placementGroups,
  };
}
