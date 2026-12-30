'use no memo';

import { getPluginStore } from 'platejs';
import {
  DatabasePlugin,
  type DatabaseSnapshot,
  buildDatabaseExportTable,
} from 'platejs/database';
import { EditorElement, type EditorElementProps } from 'platejs/static';

export const createDatabaseElementStatic = (
  pageUrl?: (databaseId: string) => string
) =>
  function DatabaseElementStatic(props: EditorElementProps) {
    const store = getPluginStore(props.editor, DatabasePlugin);
    const databaseId =
      typeof props.element.databaseId === 'string'
        ? props.element.databaseId
        : '';
    const viewId =
      typeof props.element.viewId === 'string'
        ? props.element.viewId
        : undefined;
    const snapshots = store.get('exportSnapshots') as
      | Readonly<Record<string, DatabaseSnapshot>>
      | null
      | undefined;
    const snapshot = snapshots?.[databaseId];
    const rawBaseUrl = store.get('exportBaseUrl');
    const exportBaseUrl = typeof rawBaseUrl === 'string' ? rawBaseUrl : '';
    const resolveUrl =
      pageUrl ?? ((id: string) => `${exportBaseUrl}/${encodeURIComponent(id)}`);

    if (!snapshot) {
      return (
        <EditorElement {...props} className="my-2">
          <a className="underline" href={resolveUrl(databaseId)}>
            Database
          </a>
          {props.children}
        </EditorElement>
      );
    }

    const table = buildDatabaseExportTable(snapshot, viewId);

    return (
      <EditorElement {...props} className="my-4">
        <div className="mb-2 text-base font-semibold">
          <a className="underline" href={resolveUrl(databaseId)}>
            {table.title}
          </a>
        </div>
        <table className="w-full border-collapse border border-border text-sm">
          <thead>
            <tr>
              {table.columns.map((column, index) => (
                <th
                  className="border border-border bg-muted/50 px-2 py-1 text-left font-medium"
                  key={`${column}-${index}`}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((cells, rowIndex) => (
              <tr key={`${databaseId}-${rowIndex}`}>
                {cells.map((cell, cellIndex) => (
                  <td
                    className="border border-border px-2 py-1"
                    key={`${rowIndex}-${cellIndex}`}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {props.children}
      </EditorElement>
    );
  };

export const BaseDatabaseKit = [
  DatabasePlugin.configure({
    component: createDatabaseElementStatic(),
  }),
];
