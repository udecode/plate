'use no memo';

import { cn } from 'cn';
import {
  type Editor,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  span,
  valueOf,
} from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import {
  TableCellPlugin,
  type TableElement,
  TablePlugin,
  TableRowPlugin,
  countTableLeadingHeaderRows,
  tableCell,
  tableColumnWidths,
} from 'platejs/table';
import * as React from 'react';

function getElementAtPath(
  nodes: readonly NodeJSON[],
  path: readonly number[]
): NodeJSON | undefined {
  let current: NodeJSON | undefined;
  let children: readonly NodeJSON[] = nodes;
  for (const index of path) {
    current = children[index];
    if (!current) return undefined;
    children = isElementNode(current) ? current.children : [];
  }
  return current;
}

function nodeKeyAtStaticPath(
  editor: Editor,
  path: readonly number[]
): NodeKey | undefined {
  for (const [key, at] of editor.doc.nodes(span(0, editor.doc.size()))) {
    const p = editor.doc.path(at)?.path;
    if (p && p.length === path.length && p.every((n, i) => n === path[i])) {
      return key;
    }
  }
  return undefined;
}

export function TableElementStatic({ children, ...props }: EditorElementProps) {
  const { element } = props;
  const tableEl = element as unknown as TableElement;
  const columnCount = tableColumnWidths(props.editor, tableEl).length;
  const columnWidths: readonly unknown[] | undefined = Array.isArray(
    element.columnWidths
  )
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
          .reduce<number>(
            (sum, width) => sum + (typeof width === 'number' ? width : 0),
            0
          )
      : null;
  const expanded = element.layout === 'wide' || element.layout === 'full';
  // Print engines repeat `<thead>` rows on every page a table spans.
  const headerRowCount = countTableLeadingHeaderRows(element);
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
          className="me-0 table h-px table-fixed border-separate border-spacing-0 [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:before:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:rounded-se-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:before:rounded-se-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):first-child]:rounded-es-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):first-child]:before:rounded-es-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):last-child]:rounded-ee-md [&_:is(thead,tbody):last-child>tr:last-child>:is(th,td):last-child]:before:rounded-ee-md"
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
            borderCollapse: 'separate',
            borderSpacing: 0,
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

export function TableRowElementStatic(props: EditorElementProps) {
  return (
    <EditorElement {...props} as="tr" className="h-full">
      {props.children}
    </EditorElement>
  );
}

export function TableCellElementStatic(props: EditorElementProps) {
  const { editor, element, path } = props;
  const isHeader = element.header === true;
  const rawTable =
    path.length >= 2
      ? getElementAtPath(valueOf(editor).children, path.slice(0, -2))
      : undefined;
  const tableElement =
    rawTable && isElementNode(rawTable) && rawTable.type === TablePlugin.key
      ? (rawTable as unknown as TableElement)
      : undefined;
  const compact = tableElement?.density === 'compact';
  const striped = tableElement?.striped === true;
  const stickyColumn = tableElement?.stickyColumn === true;
  const leadingHeaderRows = tableElement
    ? countTableLeadingHeaderRows(tableElement)
    : 0;

  const cellKey = nodeKeyAtStaticPath(editor, path);
  const info = cellKey ? tableCell(editor, cellKey) : null;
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

  const borderStyle = tableElement?.borderStyle;
  const hideAllBorders = borderStyle === 'none';
  const hideVerticalBorders = hideAllBorders || borderStyle === 'horizontal';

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
              ? 'bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]'
              : 'bg-muted/50'
            : isStriped
              ? isFrozen
                ? 'bg-[color-mix(in_oklab,var(--muted)_30%,var(--background))]'
                : 'bg-muted/30'
              : isLocked
                ? 'bg-amber-50/75 dark:bg-amber-950/25'
                : isFrozen
                  ? 'bg-background'
                  : 'bg-transparent',
        isLocked &&
          'bg-[length:12px_12px] bg-[position:right_4px_top_4px] rtl:bg-[position:left_4px_top_4px] bg-no-repeat',
        isHeader && 'text-start font-semibold *:m-0',
        verticalAlign === 'top' && 'align-top',
        verticalAlign === 'middle' && 'align-middle',
        verticalAlign === 'bottom' && 'align-bottom',
        !hideAllBorders && 'before:size-full',
        !hideAllBorders &&
          "before:absolute before:box-border before:select-none before:content-['']",
        !hideAllBorders &&
          borders?.bottom?.width &&
          'before:border-b before:border-b-border',
        !hideVerticalBorders &&
          borders?.right?.width &&
          'before:border-e before:border-e-border',
        !hideVerticalBorders &&
          borders?.left?.width &&
          'before:border-s before:border-s-border',
        !hideAllBorders &&
          borders?.top?.width &&
          'before:border-t before:border-t-border'
      )}
      style={{
        '--cellBackground': element.backgroundColor,
        ...(isLocked
          ? {
              backgroundImage:
                "url(\"data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='12'%20height='12'%20viewBox='0%200%2024%2024'%20fill='none'%20stroke='%23b45309'%20stroke-opacity='0.68'%20stroke-width='2.2'%20stroke-linecap='round'%20stroke-linejoin='round'%3E%3Crect%20width='18'%20height='11'%20x='3'%20y='11'%20rx='2'%20ry='2'/%3E%3Cpath%20d='M7%2011V7a5%205%200%200%201%2010%200v4'/%3E%3C/svg%3E\")",
            }
          : {}),
      }}
      colSpan={info?.colSpan ?? element.colSpan ?? 1}
      data-locked={isLocked ? 'true' : undefined}
      data-table-col={isFrozen ? '0' : undefined}
      rowSpan={info?.rowSpan ?? element.rowSpan ?? 1}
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
  TablePlugin.configure({ component: TableElementStatic }),
  TableRowPlugin.configure({
    component: TableRowElementStatic,
  }),
  TableCellPlugin.configure({
    component: TableCellElementStatic,
  }),
];
