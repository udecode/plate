'use no memo';

import {
  buildDatabaseExportTable,
  type DatabaseElementNode,
  databaseHostFacet,
  databaseId,
  DatabasePlugin,
} from 'platejs/database';
import { EditorElement, type EditorElementProps } from 'platejs/static';

export const createDatabaseElementStatic = (
  pageUrl = (id: string) => `/${encodeURIComponent(id)}`
) =>
  function DatabaseElementStatic(
    props: EditorElementProps<DatabaseElementNode>
  ) {
    const id = databaseId(props.element.databaseId);
    const source =
      id && props.editor.plugins.getFacet(databaseHostFacet)?.source(id);
    const table =
      source && buildDatabaseExportTable(source, props.element.viewId);

    if (!table) {
      return (
        <EditorElement {...props} className="my-2">
          {id ? (
            <a className="underline" href={pageUrl(id)}>
              Database
            </a>
          ) : (
            'Database'
          )}
          {props.children}
        </EditorElement>
      );
    }

    return (
      <EditorElement {...props} className="my-4">
        <div className="mb-2 text-base font-semibold">
          <a className="underline" href={pageUrl(source.id)}>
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
              <tr key={rowIndex}>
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
    exportTable: buildDatabaseExportTable,
  }),
];
