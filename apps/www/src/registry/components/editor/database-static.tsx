import { getPluginStore } from 'platejs';
import { BaseDatabasePlugin, buildDatabaseExportTable } from 'platejs/database';
import { EditorElement, type EditorElementProps } from 'platejs/static';

export const createDatabaseElementStatic = (
  pageUrl?: (databaseId: string) => string
) =>
  function DatabaseElementStatic(
    props: EditorElementProps<typeof BaseDatabasePlugin>
  ) {
    const store = getPluginStore(props.editor, BaseDatabasePlugin);
    const snapshot = store.get('exportSnapshots')?.[props.element.databaseId];
    const resolveUrl =
      pageUrl ??
      ((databaseId: string) =>
        `${store.get('exportBaseUrl') ?? ''}/${encodeURIComponent(databaseId)}`);

    if (!snapshot) {
      return (
        <EditorElement {...props} className="my-2">
          <a className="underline" href={resolveUrl(props.element.databaseId)}>
            Database
          </a>
          {props.children}
        </EditorElement>
      );
    }

    const table = buildDatabaseExportTable(snapshot, props.element.viewId);

    return (
      <EditorElement {...props} className="my-4">
        <div className="mb-2 text-base font-semibold">
          <a className="underline" href={resolveUrl(props.element.databaseId)}>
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
              <tr key={`${props.element.databaseId}-${rowIndex}`}>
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
  BaseDatabasePlugin.configure({
    component: createDatabaseElementStatic(),
  }),
];
