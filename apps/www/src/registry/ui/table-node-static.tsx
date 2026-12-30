import * as React from 'react';

import type { Descendant, TTableCellElement, TTableElement } from 'platejs';
import type { SlateElementProps } from 'platejs/static';

import { BaseTablePlugin, getCellTypes } from '@platejs/table';
import { ElementApi, TextApi } from 'platejs';
import { SlateElement } from 'platejs/static';

import { cn } from '@/lib/utils';

export function TableElementStatic({
  children,
  ...props
}: SlateElementProps<TTableElement>) {
  const { disableMarginLeft } = props.editor.getOptions(BaseTablePlugin);
  const marginLeft = disableMarginLeft ? 0 : props.element.marginLeft;

  return (
    <SlateElement
      {...props}
      className="overflow-x-auto py-5"
      style={{ paddingLeft: marginLeft }}
    >
      <div className="group/table relative w-fit">
        <table
          className="mr-0 ml-px table h-px table-fixed border-collapse"
          style={{ borderCollapse: 'collapse', width: '100%' }}
        >
          <tbody className="min-w-full">{children}</tbody>
        </table>
      </div>
    </SlateElement>
  );
}

export function TableRowElementStatic(props: SlateElementProps) {
  const { editor, element } = props;
  const cellTypes = getCellTypes(editor);
  const isCell = (child: Descendant) =>
    ElementApi.isElement(child) && cellTypes.includes(child.type);
  const allCells = element.children.every(isCell);
  const hasCells = element.children.some(isCell);
  const isBlankText = (child: Descendant) =>
    TextApi.isText(child) && !child.text.trim();
  const isBlank = element.children.every(isBlankText);

  const renderMixed = (
    staticChildren: React.ReactElement<{ children?: Descendant[] }>
  ) =>
    element.children.map((child, index) => {
      if (isCell(child)) {
        return React.cloneElement(staticChildren, {
          children: [child],
          key: index,
        });
      }
      if (isBlankText(child)) return null;

      return (
        <td key={index} className="p-0">
          {React.cloneElement(staticChildren, { children: [child] })}
        </td>
      );
    });

  const renderRowChildren = () => {
    if (allCells) return props.children;
    // A row covered by row spans has no cells, only an empty text.
    if (!hasCells) {
      return isBlank ? null : <td className="p-0">{props.children}</td>;
    }
    if (Array.isArray(props.children)) {
      const [first, ...rest] = props.children;

      if (
        React.isValidElement<{ children?: Descendant[] }>(first) &&
        Array.isArray(first.props.children)
      ) {
        return [renderMixed(first), ...rest];
      }
    }
    if (
      React.isValidElement<{ children?: Descendant[] }>(props.children) &&
      Array.isArray(props.children.props.children)
    ) {
      return renderMixed(props.children);
    }

    return props.children;
  };

  return (
    <SlateElement {...props} as="tr" className="h-full">
      {renderRowChildren()}
    </SlateElement>
  );
}

export function TableCellElementStatic({
  isHeader,
  ...props
}: SlateElementProps<TTableCellElement> & {
  isHeader?: boolean;
}) {
  const { editor, element, path } = props;
  const { api } = editor.getPlugin(BaseTablePlugin);

  const { minHeight, width } = api.table.getCellSize({ element, path });
  const borders = api.table.getCellBorders({ element, path });

  return (
    <SlateElement
      {...props}
      as={isHeader ? 'th' : 'td'}
      className={cn(
        'h-full overflow-visible border-none bg-background p-0',
        element.background ? 'bg-(--cellBackground)' : 'bg-background',
        isHeader && 'text-left font-normal *:m-0',
        'before:size-full',
        "before:absolute before:box-border before:select-none before:content-['']",
        borders &&
          cn(
            borders.bottom?.size && 'before:border-b before:border-b-border',
            borders.right?.size && 'before:border-r before:border-r-border',
            borders.left?.size && 'before:border-l before:border-l-border',
            borders.top?.size && 'before:border-t before:border-t-border'
          )
      )}
      style={
        {
          '--cellBackground': element.background,
          maxWidth: width || 240,
          minWidth: width || 120,
        } as React.CSSProperties
      }
      attributes={{
        ...props.attributes,
        colSpan: api.table.getColSpan(element),
        rowSpan: api.table.getRowSpan(element),
      }}
    >
      <div
        className="relative z-20 box-border h-full px-4 py-2"
        style={{ minHeight }}
      >
        {props.children}
      </div>
    </SlateElement>
  );
}

export function TableCellHeaderElementStatic(
  props: SlateElementProps<TTableCellElement>
) {
  return <TableCellElementStatic {...props} isHeader />;
}
