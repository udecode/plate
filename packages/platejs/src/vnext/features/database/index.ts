import { definePlugin, escapeHtmlAttr } from '../../core';

export interface DatabaseColumn {
  readonly id: string;
  readonly name: string;
  readonly type: 'checkbox' | 'date' | 'number' | 'select' | 'text';
}

export interface DatabaseRow {
  readonly cells: Readonly<Record<string, unknown>>;
  readonly id: string;
}

export const DatabasePlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    return {
      getRow: (tableId: string, rowId: string) =>
        ed.read.record(`db:${tableId}`, rowId) as DatabaseRow | undefined,
      listRows: (tableId: string): DatabaseRow[] => {
        const recs = ed.read.records();
        const colKey = `db:${tableId}`;
        const col = Object.hasOwn(recs, colKey) ? recs[colKey] : {};
        return Object.values(col) as DatabaseRow[];
      },
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      deleteRow: (tableId: string, rowId: string) => {
        ed.tx((tx) => {
          tx.deleteRecord(`db:${tableId}`, rowId);
        });
      },
      upsertRow: (
        tableId: string,
        rowId: string,
        cells: Readonly<Record<string, unknown>>
      ) => {
        ed.tx((tx) => {
          tx.setRecord(`db:${tableId}`, rowId, {
            cells,
            id: rowId,
          } satisfies DatabaseRow);
        });
      },
    };
  },
  key: 'database',
  node: { type: 'database', void: true },
  renderStatic: (node) => {
    const { id } = node as Record<string, unknown>;
    return `<section data-database-id="${escapeHtmlAttr(typeof id === 'string' ? id : '')}"></section>`;
  },
});
