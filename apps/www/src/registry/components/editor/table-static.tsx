import { cn } from 'cn';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from 'platejs/table';
import * as React from 'react';

export function TableElementStatic({
  children,
  ...props
}: EditorElementProps<typeof BaseTablePlugin>) {
  const columnCount = props.editor
    .plugin(BaseTablePlugin)
    .api.columnWidths(props.element).length;
  const columnWidths = Array.isArray(props.element.columnWidths)
    ? props.element.columnWidths
    : undefined;
  const hasAnyExplicitWidths = Boolean(
    columnWidths?.some((width) => typeof width === 'number' && width > 0)
  );
  const hasAllExplicitWidths = Boolean(
    columnWidths &&
    columnCount > 0 &&
    columnWidths.length >= columnCount &&
    columnWidths
      .slice(0, columnCount)
      .every((width) => typeof width === 'number' && width > 0)
  );
  const totalWidth =
    columnWidths && hasAllExplicitWidths
      ? columnWidths
          .slice(0, columnCount)
          .reduce<number>((sum, width) => sum + (width ?? 0), 0)
      : null;

  return (
    <EditorElement
      {...props}
      className="overflow-x-auto py-5"
      style={{ paddingInlineStart: props.element.marginLeft }}
    >
      <div
        className={cn(
          'group/table relative',
          hasAllExplicitWidths ? 'w-fit' : 'w-full'
        )}
      >
        <table
          className="me-0 table h-px table-fixed border-collapse"
          style={{
            borderCollapse: 'collapse',
            width: totalWidth ? `${totalWidth}px` : '100%',
          }}
        >
          {hasAnyExplicitWidths && columnWidths && columnCount > 0 && (
            <colgroup>
              {Array.from({ length: columnCount }, (_, index) => {
                const width = columnWidths[index];

                return (
                  <col
                    key={index}
                    style={
                      typeof width === 'number' && width > 0
                        ? { width: `${width}px` }
                        : undefined
                    }
                  />
                );
              })}
            </colgroup>
          )}
          <tbody className="min-w-full">{children}</tbody>
        </table>
      </div>
    </EditorElement>
  );
}

export function TableRowElementStatic(
  props: EditorElementProps<typeof BaseTableRowPlugin>
) {
  return (
    <EditorElement {...props} as="tr" className="h-full">
      {props.children}
    </EditorElement>
  );
}

export function TableCellElementStatic(
  props: EditorElementProps<typeof BaseTableCellPlugin>
) {
  const { editor, element, path } = props;
  const isHeader = element.header === true;
  const table = editor.plugin(BaseTablePlugin);

  const info = table.read.cell({ at: path });
  const { borders, size } = info ?? {
    borders: undefined,
    size: { minHeight: 0, width: 0 },
  };

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cn(
        'relative h-full overflow-visible border-none p-0',
        element.backgroundColor
          ? 'bg-(--cellBackground)'
          : isHeader
            ? 'bg-muted/50'
            : 'bg-background',
        isHeader && 'text-start font-medium *:m-0',
        'before:size-full',
        "before:absolute before:box-border before:select-none before:content-['']",
        borders?.bottom?.width && 'before:border-b before:border-b-border',
        borders?.right?.width && 'before:border-e before:border-e-border',
        borders?.left?.width && 'before:border-s before:border-s-border',
        borders?.top?.width && 'before:border-t before:border-t-border'
      )}
      style={
        {
          '--cellBackground': element.backgroundColor,
        } as React.CSSProperties
      }
      attributes={{
        ...props.attributes,
        colSpan: info?.colSpan ?? element.colSpan ?? 1,
        rowSpan: info?.rowSpan ?? element.rowSpan ?? 1,
      }}
    >
      <div
        className="relative z-20 box-border h-full px-3 py-2"
        style={{
          minHeight: (info?.rowSpan ?? 1) === 1 ? size.minHeight : undefined,
        }}
      >
        {props.children}
      </div>
    </EditorElement>
  );
}

export const BaseTableKit = [
  BaseTablePlugin.configure({ component: TableElementStatic }),
  BaseTableRowPlugin.configure({
    component: TableRowElementStatic,
  }),
  BaseTableCellPlugin.configure({
    component: TableCellElementStatic,
  }),
];
