import {
  type Descendant,
  type Editor,
  isElementNode,
  nodesIsContent,
} from '../../core';
import { TableMap } from './table-map';
import type { TableSelection } from './types';

export type TableFormat = 'csv' | 'markdown' | 'tsv';

function escapeMarkdown(value: string) {
  return value
    .replace(/(\\*)\|/g, (_, slashes: string) => `${slashes + slashes}\\|`)
    .replace(/<(?=[!/A-Za-z?])/g, '&lt;')
    .replace(/\r\n?|\n/g, '<br>');
}

export function serializeTable(
  editor: Editor,
  view: TableSelection | null,
  format: TableFormat,
  explicit: boolean
) {
  if (format !== 'csv' && format !== 'markdown' && format !== 'tsv') {
    throw new TypeError(
      "Table serialize format must be 'csv', 'markdown', or 'tsv'."
    );
  }
  if (!view?.rectangular) return null;
  const [table] = view.table;
  const map = TableMap.get(table);
  if (map.width === 0) return null;
  const { minRow, maxRow, minCol, maxCol } =
    explicit || view.cells.length > 1
      ? view.bounds
      : { maxCol: map.width - 1, maxRow: map.height - 1, minCol: 0, minRow: 0 };
  const isContent = (node: Descendant) => nodesIsContent(editor, node);
  const text = (node: Descendant): string =>
    isElementNode(node)
      ? node.children.filter(isContent).map(text).join('')
      : node.text;
  const rows: number[] = [];
  for (let r = minRow; r <= maxRow; r += 1) {
    if (isContent(table.children[r])) rows.push(r);
  }
  const columns: number[] = [];
  for (let c = minCol; c <= maxCol; c += 1) {
    if (
      rows.some((r) => {
        const cell = map.cellNode(table, map.ordinalAt(r, c));
        return cell && isContent(cell);
      })
    ) {
      columns.push(c);
    }
  }
  if (!columns.length) return null;
  const alignments = columns.map(() => new Set<unknown>());
  const values = rows.map((r) =>
    columns.map((c, i) => {
      const ord = map.ordinalAt(r, c);
      if (ord < 0 || map.cellRows[ord] !== r || map.cellCols[ord] !== c) {
        return '';
      }
      const cell = map.cellNode(table, ord);
      if (!cell || !isContent(cell)) return '';
      const blocks = cell.children.filter(isContent);
      if (format === 'markdown') {
        for (const block of blocks) {
          if (isElementNode(block)) alignments[i].add(block.textAlign);
        }
      }
      return blocks.map(text).join('\n');
    })
  );
  if (format === 'markdown') {
    const lines = values.map(
      (row) => `| ${row.map(escapeMarkdown).join(' | ')} |`
    );
    const divider = alignments.map((set) => {
      if (set.size !== 1) return '---';
      if (set.has('center')) return ':---:';
      if (set.has('right')) return '---:';
      return set.has('left') ? ':---' : '---';
    });
    lines.splice(1, 0, `| ${divider.join(' | ')} |`);
    return lines.join('\n');
  }
  const csv = format === 'csv';
  const quote = csv ? /[",\r\n]/ : /^"|[\t\r\n]/;
  const lines = values.map((row) =>
    row
      .map((field) =>
        quote.test(field) ? `"${field.replaceAll('"', '""')}"` : field
      )
      .join(csv ? ',' : '\t')
  );
  return csv ? lines.join('\r\n') : `${lines.join('\n')}\n`;
}
