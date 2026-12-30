import type { NodeJSON } from 'platejs';

export const text = (value: string, marks: Record<string, unknown> = {}) => ({
  ...marks,
  text: value,
});

export const p = (...children: NodeJSON[]) => ({
  children,
  type: 'paragraph',
});

export const table = (rows: string[][]) => ({
  children: rows.map((cells, rowIndex) => ({
    children: cells.map((cell) => ({
      children: [p(text(cell))],
      header: rowIndex === 0,
      type: 'tableCell',
    })),
    type: 'tableRow',
  })),
  stickyHeader: true,
  type: 'table',
});
