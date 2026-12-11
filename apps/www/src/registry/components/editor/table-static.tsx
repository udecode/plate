import { cn } from 'cn';
import { ElementApi } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from 'platejs/table';
import * as React from 'react';

function countLeadingHeaderRows(children: readonly unknown[]): number {
  const firstBodyRow = children.findIndex(
    (row) =>
      !ElementApi.isElement(row) ||
      !row.children.some((cell) => ElementApi.isElement(cell)) ||
      row.children.some(
        (cell) => ElementApi.isElement(cell) && cell.header !== true
      )
  );

  let count = firstBodyRow === -1 ? children.length : firstBodyRow;

  while (count > 0) {
    let crossesBoundary = false;

    for (let rowIndex = 0; rowIndex < count; rowIndex += 1) {
      const row = children[rowIndex];

      if (!ElementApi.isElement(row)) continue;
      for (const cell of row.children) {
        if (!ElementApi.isElement(cell)) continue;
        const rowSpan =
          typeof cell.rowSpan === 'number' && cell.rowSpan > 1
            ? Math.floor(cell.rowSpan)
            : 1;

        if (rowIndex + rowSpan > count) {
          crossesBoundary = true;
          break;
        }
      }
      if (crossesBoundary) break;
    }

    if (!crossesBoundary) break;
    count -= 1;
  }

  return count;
}

export function TableElementStatic({
  children,
  ...props
}: EditorElementProps<typeof BaseTablePlugin>) {
  const { element } = props;
  const columnCount = props.editor
    .plugin(BaseTablePlugin)
    .api.columnWidths(element).length;
  const columnWidths = Array.isArray(element.columnWidths)
    ? element.columnWidths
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
  const expanded = element.layout === 'wide' || element.layout === 'full';
  // Print engines repeat `<thead>` rows on every page a table spans.
  const headerRowCount = countLeadingHeaderRows(element.children);
  const childRows = headerRowCount > 0 ? React.Children.toArray(children) : [];
  const headerRows =
    headerRowCount > 0 ? childRows.slice(0, headerRowCount) : [];
  const bodyRows = headerRowCount > 0 ? childRows.slice(headerRowCount) : null;

  return (
    <EditorElement
      {...props}
      className="overflow-x-auto py-5"
      style={{ paddingInlineStart: element.marginLeft }}
    >
      <div
        className={cn(
          'group/table relative',
          hasAllExplicitWidths && !expanded ? 'w-fit' : 'w-full'
        )}
      >
        <table
          className="me-0 table h-px table-fixed border-collapse"
          data-editor-repeat-header-rows={
            element.stickyHeader &&
            headerRowCount > 0 &&
            headerRowCount < element.children.length
              ? String(headerRowCount)
              : undefined
          }
          data-table-border-style={element.borderStyle}
          data-table-density={element.density}
          data-table-layout={element.layout}
          data-table-sticky-column={element.stickyColumn || undefined}
          data-table-sticky-header={element.stickyHeader || undefined}
          data-table-striped={element.striped || undefined}
          style={{
            borderCollapse: 'collapse',
            minWidth: expanded ? '100%' : undefined,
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
          {headerRows.length > 0 && (
            <thead className="min-w-full print:table-header-group">
              {headerRows}
            </thead>
          )}
          {headerRowCount === 0 ? (
            <tbody className="min-w-full">{children}</tbody>
          ) : (
            bodyRows &&
            bodyRows.length > 0 && (
              <tbody className="min-w-full">{bodyRows}</tbody>
            )
          )}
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
  const tableElement =
    path.length >= 2
      ? editor.read.nodes.get(path.slice(0, -2), { type: BaseTablePlugin })?.[0]
      : undefined;
  const compact = tableElement?.density === 'compact';
  const striped = tableElement?.striped === true;
  const stickyColumn = tableElement?.stickyColumn === true;
  const leadingHeaderRows = tableElement
    ? countLeadingHeaderRows(tableElement.children)
    : 0;

  const info = table.read.cell({ at: path });
  const { borders, size } = info ?? {
    borders: undefined,
    size: { minHeight: 0, width: 0 },
  };
  const bodyRowIndex = (info?.row ?? 0) - leadingHeaderRows;
  const isStriped =
    striped && !isHeader && bodyRowIndex >= 0 && bodyRowIndex % 2 === 1;
  const isFrozen = stickyColumn && info?.col === 0;
  const isLocked = (element as { locked?: boolean }).locked === true;
  const { verticalAlign } = element;

  return (
    <EditorElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cn(
        isFrozen
          ? 'sticky start-0 z-25 shadow-[inset_-1px_0_0_var(--border)] rtl:shadow-[inset_1px_0_0_var(--border)]'
          : 'relative',
        'h-full overflow-visible border-none p-0',
        element.backgroundColor
          ? 'bg-(--cellBackground)'
          : isHeader
            ? isFrozen
              ? 'bg-muted'
              : 'bg-muted/50'
            : isStriped
              ? isFrozen
                ? 'bg-[color-mix(in_oklab,var(--muted)_30%,var(--background))]'
                : 'bg-muted/30'
              : isLocked
                ? 'bg-amber-50/75 dark:bg-amber-950/25'
                : 'bg-background',
        isLocked &&
          'bg-[length:12px_12px] bg-[position:right_4px_top_4px] rtl:bg-[position:left_4px_top_4px] bg-no-repeat',
        isHeader && 'text-start font-medium *:m-0',
        verticalAlign === 'top' && 'align-top',
        verticalAlign === 'middle' && 'align-middle',
        verticalAlign === 'bottom' && 'align-bottom',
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
          ...(isLocked
            ? {
                backgroundImage:
                  "url(\"data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='12'%20height='12'%20viewBox='0%200%2024%2024'%20fill='none'%20stroke='%23b45309'%20stroke-opacity='0.68'%20stroke-width='2.2'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Crect%20width='18'%20height='11'%20x='3'%20y='11'%20rx='2'%20ry='2'/%3E%3Cpath%20d='M7%2011V7a5%205%200%200%201%2010%200v4'/%3E%3C/svg%3E\")",
              }
            : {}),
        } as React.CSSProperties
      }
      attributes={{
        ...props.attributes,
        colSpan: info?.colSpan ?? element.colSpan ?? 1,
        'data-locked': isLocked ? 'true' : undefined,
        'data-table-col': isFrozen ? '0' : undefined,
        rowSpan: info?.rowSpan ?? element.rowSpan ?? 1,
      }}
    >
      <div
        className={cn(
          'relative z-20 box-border h-full',
          compact ? 'px-2.5 py-1 text-[13px]' : 'px-3 py-2',
          isLocked && 'pe-6',
          verticalAlign === 'middle' && 'flex flex-col justify-center',
          verticalAlign === 'bottom' && 'flex flex-col justify-end'
        )}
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
