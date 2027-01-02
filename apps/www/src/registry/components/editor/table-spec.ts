import { draw, type ElementNode } from 'platejs';
import {
  countTableLeadingHeaderRows,
  type TableCellElement as TableCellElementNode,
  type TableElement as TableElementNode,
} from 'platejs/table';

export const ROW_NO_CONTROLS_CLASS =
  'group/row [&[style*="--tableRowMinHeight"]]:h-[calc(var(--tableRowMinHeight)+var(--page-space,0px))] md:[@media(hover:hover)]:[&:hover>td>.editor-row-drag-handle]:opacity-100 data-[table-resizing=true]:[&>td>.editor-row-drag-handle]:opacity-0 data-editor-dragging:opacity-50';

const CELL_SELECTION_OUTLINE_CLASS =
  "data-[table-cell-selected=true]:before:z-10 data-[table-cell-selected=true]:before:bg-editor-primary/8 data-[table-cell-selection-edges]:after:pointer-events-none data-[table-cell-selection-edges]:after:absolute data-[table-cell-selection-edges]:after:inset-0 data-[table-cell-selection-edges]:after:z-25 data-[table-cell-selection-edges]:after:box-border data-[table-cell-selection-edges]:after:border-editor-primary data-[table-cell-selection-edges]:after:content-[''] data-[table-cell-selection-edges~=top]:after:border-t-2 data-[table-cell-selection-edges~=bottom]:after:border-b-2 data-[table-cell-selection-edges~=start]:after:border-s-2 data-[table-cell-selection-edges~=end]:after:border-e-2";

const CELL_STANDARD_EDGE_NO_CONTROLS =
  'group-first/row:before:border-t group-first/row:before:border-t-border first:before:border-s first:before:border-s-border';

const CELL_PASSIVE_BASE_CLASS = `relative box-border h-full min-w-0 overflow-hidden border-none px-2 py-2 md:px-3 wrap-break-word [&>[data-editor-node="element"].py-1]:py-0 [&>[data-widget-content]>[data-editor-node="element"].py-1]:py-0 before:pointer-events-none before:inset-0 before:size-full before:absolute before:box-border before:select-none before:content-[''] group-data-page-top/row:[--page-space:inherit] group-data-page-top/row:before:[--page-space:inherit] group-data-page-top/row:before:top-(--page-space) group-data-page-top/row:before:h-auto group-data-page-top/row:after:[--page-space:inherit] group-data-page-top/row:after:top-(--page-space)! group-data-[page-top=bare]/row:before:border-t group-data-[page-top=bare]/row:before:border-t-border ${CELL_SELECTION_OUTLINE_CLASS}`;

export const CELL_PASSIVE_NORMAL_CLASS = `${CELL_PASSIVE_BASE_CLASS} align-top bg-transparent before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;

export const CELL_PASSIVE_HEADER_CLASS = `${CELL_PASSIVE_BASE_CLASS} align-top bg-muted/50 text-start font-semibold *:m-0 before:border-b before:border-b-border before:border-e before:border-e-border ${CELL_STANDARD_EDGE_NO_CONTROLS}`;

const TABLE_CORNER_RADIUS_CLASS =
  '[&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:before:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):first-child]:after:rounded-ss-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:rounded-se-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:before:rounded-se-md [&_:is(thead,colgroup+tbody,tbody:first-child)>tr:first-child>:is(th,td):last-child]:after:rounded-se-md [&_:is(thead,tbody,tfoot):last-child>tr:last-child>:is(th,td):first-child]:rounded-es-md [&_:is(thead,tbody,tfoot):last-child>tr:last-child>:is(th,td):first-child]:before:rounded-es-md [&_:is(thead,tbody,tfoot):last-child>tr:last-child>:is(th,td):first-child]:after:rounded-es-md [&_:is(thead,tbody,tfoot):last-child>tr:last-child>:is(th,td):last-child]:rounded-ee-md [&_:is(thead,tbody,tfoot):last-child>tr:last-child>:is(th,td):last-child]:before:rounded-ee-md [&_:is(thead,tbody,tfoot):last-child>tr:last-child>:is(th,td):last-child]:after:rounded-ee-md';

export const TABLE_PASSIVE_CONTAINER_BASE_CLASS = `-ms-4 ${TABLE_CORNER_RADIUS_CLASS} [&_thead+tbody>tr:first-child:not([data-page-top=bare])>:is(td,th)]:before:border-t-0 data-[table-density=compact]:[&_:is(td,th)]:px-2.5 data-[table-density=compact]:[&_:is(td,th)]:py-1 data-[table-density=compact]:[&_:is(td,th)]:text-[13px] data-[table-striped=true]:[&_tbody_tr:nth-child(even)_td:not([style*="--cellBackground"])]:bg-muted/30 data-[table-sticky-header=true]:[&_[data-table-scroll][data-table-scroll-x-fit=true]]:overflow-x-clip data-[table-sticky-header=true]:[&_thead_th]:sticky! data-[table-sticky-header=true]:[&_thead_th]:top-0 data-[table-sticky-header=true]:[&_thead_th]:z-30 data-[table-sticky-header=true]:[&_thead_th]:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))] data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_thead_th]:relative! data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_thead_th]:top-auto data-[table-sticky-header=true]:[[data-editor-paged=true]_&]:[&_thead_th]:z-auto data-[table-sticky-header=true]:print:[&_thead_th]:relative! data-[table-sticky-header=true]:print:[&_thead_th]:top-auto data-[table-sticky-header=true]:print:[&_thead_th]:z-auto data-[table-sticky-column=true]:[&_tr>:is(td,th):first-child]:sticky! data-[table-sticky-column=true]:[&_tr>:is(td,th):first-child]:start-0 data-[table-sticky-column=true]:[&_tr>:is(td,th):first-child]:z-25 data-[table-sticky-column=true]:[&_tr>:is(td,th):first-child]:shadow-[inset_-1px_0_0_var(--border)] data-[table-sticky-column=true]:rtl:[&_tr>:is(td,th):first-child]:shadow-[inset_1px_0_0_var(--border)] data-[table-sticky-column=true]:[&_tr>td:first-child:not([style*="--cellBackground"])]:bg-background data-[table-sticky-column=true]:[&_tr>th:first-child:not([style*="--cellBackground"])]:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))] data-[table-border-style=none]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-border/40 data-[table-border-style=none]:[&_:is(td,th)]:group-hover/table:before:border-dashed data-[table-border-style=horizontal]:[&_:is(td,th)]:before:border-x-transparent data-[table-border-style=outer]:[&_:is(td,th)]:before:border-transparent data-[table-border-style=outer]:[&_table]:rounded-md data-[table-border-style=outer]:[&_table]:border data-[table-border-style=outer]:[&_table]:border-border data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node]]:before:z-10 data-[table-block-selected=true]:[&_:is(td,th)[data-editor-node]]:before:bg-(--node-selection-tint) data-[editor-selection-mode~=node]:[&_:is(td,th)[data-editor-node]]:before:z-10 data-[editor-selection-mode~=node]:[&_:is(td,th)[data-editor-node]]:before:bg-(--node-selection-tint) data-[table-expanded-selection=true]:selection:bg-transparent data-[table-expanded-selection=true]:selection:text-current data-[multi-row-selection=true]:[&_.editor-row-drag-handle:not([aria-expanded=true])]:hidden`;

export const TABLE_LAYOUT_DEFAULT_CLASS =
  'md:-me-7 [[data-readonly=true]_&]:md:me-0';

export const TABLE_LAYOUT_WIDE_CLASS =
  'md:-ms-14 md:-me-17 lg:-ms-20 lg:-me-23 [[data-readonly=true]_&]:md:-me-10 [[data-readonly=true]_&]:lg:-me-16';

export const TABLE_LAYOUT_FULL_CLASS =
  'md:-ms-20 md:-me-23 lg:-ms-32 lg:-me-35 [[data-readonly=true]_&]:md:-me-16 [[data-readonly=true]_&]:lg:-me-28';

export const TABLE_PASSIVE_SCROLL_FRAME_CLASS =
  "relative min-w-0 before:pointer-events-none before:absolute before:top-5 before:bottom-7 before:start-0 before:z-30 before:w-8 before:bg-gradient-to-r before:from-background before:via-background/80 before:to-transparent before:shadow-[inset_8px_0_10px_-8px_rgb(0_0_0/0.12)] dark:before:shadow-[inset_8px_0_10px_-8px_rgb(0_0_0/0.4)] rtl:before:bg-gradient-to-l rtl:before:shadow-[inset_-8px_0_10px_-8px_rgb(0_0_0/0.12)] before:opacity-0 before:transition-opacity before:duration-150 before:[mask-image:var(--table-scroll-fade-mask,none)] before:content-[''] data-[table-scroll-start=true]:before:opacity-100 print:before:hidden after:pointer-events-none after:absolute after:top-5 after:bottom-7 after:end-0 after:z-30 after:w-8 after:bg-gradient-to-l after:from-background after:via-background/80 after:to-transparent after:shadow-[inset_-8px_0_10px_-8px_rgb(0_0_0/0.12)] dark:after:shadow-[inset_-8px_0_10px_-8px_rgb(0_0_0/0.4)] rtl:after:bg-gradient-to-r rtl:after:shadow-[inset_8px_0_10px_-8px_rgb(0_0_0/0.12)] after:opacity-0 after:transition-opacity after:duration-150 after:[mask-image:var(--table-scroll-fade-mask,none)] after:content-[''] data-[table-scroll-end=true]:after:opacity-100 print:after:hidden";

export const TABLE_PASSIVE_SCROLL_CLASS =
  'w-full max-w-full overflow-x-auto pt-5 pb-7 md:pe-7 [[data-readonly=true]_&]:md:pe-0';

export const TABLE_PASSIVE_WRAPPER_CLASS =
  'group/table relative w-full data-[table-fit-width=true]:w-fit ps-4 [&:active_[data-table-resize-handle]:not(:active)]:cursor-text [&:is(:hover,[data-table-hovered])_[data-table-extend-bar]]:opacity-100 md:[@media(hover:hover)]:[&:is(:hover,[data-table-hovered])_[data-table-overlay]_:is([data-table-column-handle],[data-table-insert-line])]:opacity-100';

const LOCKED_CELL_ICON_CLASS =
  'pe-6 md:pe-6 bg-[url("data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%2212%22%20height=%2212%22%20viewBox=%220%200%2024%2024%22%20fill=%22none%22%20stroke=%22%23b45309%22%20stroke-opacity=%220.68%22%20stroke-width=%222.2%22%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22%3E%3Crect%20width=%2218%22%20height=%2211%22%20x=%223%22%20y=%2211%22%20rx=%222%22%20ry=%222%22/%3E%3Cpath%20d=%22M7%2011V7a5%205%200%200%201%2010%200v4%22/%3E%3C/svg%3E")] bg-[length:12px_12px] bg-[position:right_4px_top_4px] rtl:bg-[position:left_4px_top_4px] bg-no-repeat';

export function buildPassiveCellClassName(element: TableCellElementNode) {
  const isHeader = element.header === true;
  const cellLocked = (element as { locked?: boolean }).locked === true;
  const { backgroundColor, borders, verticalAlign } = element;

  if (!backgroundColor && !verticalAlign && !borders && !cellLocked) {
    return isHeader ? CELL_PASSIVE_HEADER_CLASS : CELL_PASSIVE_NORMAL_CLASS;
  }

  const hideBottom = borders?.bottom?.width === 0;
  const hideRight = borders?.right?.width === 0;
  const hideTop = borders?.top?.width === 0;
  const hideLeft = borders?.left?.width === 0;

  return [
    CELL_PASSIVE_BASE_CLASS,
    backgroundColor
      ? 'bg-(--cellBackground)'
      : isHeader
        ? 'bg-muted/50'
        : cellLocked
          ? 'bg-amber-50/75 dark:bg-amber-950/25'
          : 'bg-transparent',
    cellLocked && LOCKED_CELL_ICON_CLASS,
    isHeader && 'text-start font-semibold *:m-0',
    verticalAlign === 'middle'
      ? 'align-middle'
      : verticalAlign === 'bottom'
        ? 'align-bottom'
        : 'align-top',
    !hideBottom &&
      (borders?.bottom
        ? 'before:border-b! before:border-b-border!'
        : 'before:border-b before:border-b-border'),
    !hideRight &&
      (borders?.right
        ? 'before:border-e! before:border-e-border!'
        : 'before:border-e before:border-e-border'),
    hideTop
      ? 'before:border-t-0!'
      : borders?.top
        ? 'before:border-t! before:border-t-border!'
        : 'group-first/row:before:border-t group-first/row:before:border-t-border',
    hideLeft
      ? 'before:border-s-0!'
      : borders?.left
        ? 'before:border-s! before:border-s-border!'
        : 'first:before:border-s first:before:border-s-border',
  ]
    .filter(Boolean)
    .join(' ');
}

export const tableDomSpec = (element: ElementNode) => {
  const tableEl = element as TableElementNode;
  const {
    borderStyle,
    density,
    layout,
    marginLeft,
    stickyColumn,
    stickyHeader,
    striped,
  } = tableEl;
  const headerRows =
    stickyHeader === true ? countTableLeadingHeaderRows(tableEl) : 0;
  const pinnedHeaderCount =
    headerRows < tableEl.children.length ? headerRows : 0;
  const layoutClass =
    layout === 'wide'
      ? TABLE_LAYOUT_WIDE_CLASS
      : layout === 'full'
        ? TABLE_LAYOUT_FULL_CLASS
        : TABLE_LAYOUT_DEFAULT_CLASS;

  return draw({
    attrs: {
      'data-editor-node': 'element',
      'data-node-selection-highlight': 'self',
      ...(borderStyle ? { 'data-table-border-style': borderStyle } : {}),
      ...(density ? { 'data-table-density': density } : {}),
      ...(layout ? { 'data-table-layout': layout } : {}),
      ...(stickyColumn === true ? { 'data-table-sticky-column': 'true' } : {}),
      ...(stickyHeader === true ? { 'data-table-sticky-header': 'true' } : {}),
      ...(striped === true ? { 'data-table-striped': 'true' } : {}),
    },
    children: [
      draw({
        attrs: { 'data-table-scroll-frame': 'true' },
        children: [
          draw({
            attrs: { 'data-table-scroll': 'true' },
            children: [
              draw({
                attrs: { 'data-table-wrapper': 'true' },
                children: [
                  draw({
                    attrs: {
                      'data-table-passive': 'true',
                      ...(pinnedHeaderCount > 0
                        ? {
                            'data-editor-repeat-header-rows':
                              String(pinnedHeaderCount),
                          }
                        : {}),
                    },
                    children: [
                      // The view draws the pinned rows in here.
                      ...(pinnedHeaderCount > 0
                        ? [
                            draw({
                              children: [],
                              className: 'min-w-full print:table-header-group',
                              tag: 'thead',
                            }),
                          ]
                        : []),
                      draw({
                        children: [0],
                        className: 'min-w-full',
                        tag: 'tbody',
                      }),
                    ],
                    className:
                      'me-0 table h-px w-full table-fixed border-separate border-spacing-0',
                    tag: 'table',
                  }),
                ],
                className: TABLE_PASSIVE_WRAPPER_CLASS,
                tag: 'div',
              }),
            ],
            className: TABLE_PASSIVE_SCROLL_CLASS,
            tag: 'div',
          }),
        ],
        className: TABLE_PASSIVE_SCROLL_FRAME_CLASS,
        tag: 'div',
      }),
    ],
    className: `${TABLE_PASSIVE_CONTAINER_BASE_CLASS} ${layoutClass}`,
    ...(marginLeft ? { style: { paddingInlineStart: `${marginLeft}px` } } : {}),
    tag: 'div',
  });
};

export const tableRowDomSpec = (element: ElementNode) => {
  const rowSize = element.height;
  return draw({
    className: ROW_NO_CONTROLS_CLASS,
    ...(typeof rowSize === 'number' || typeof rowSize === 'string'
      ? { style: { '--tableRowMinHeight': `${rowSize}px` } }
      : {}),
    tag: 'tr',
  });
};

export const tableCellDomSpec = (element: ElementNode) => {
  const cellEl = element as TableCellElementNode;
  const isHeader = cellEl.header === true;
  const cellLocked = (cellEl as { locked?: boolean }).locked === true;
  const { backgroundColor, colSpan, rowSpan } = cellEl;
  const attrs: Record<string, string> = {};
  if (colSpan && colSpan > 1) attrs.colspan = String(colSpan);
  if (rowSpan && rowSpan > 1) attrs.rowspan = String(rowSpan);
  if (cellLocked) attrs['data-locked'] = 'true';
  return draw({
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    className: buildPassiveCellClassName(cellEl),
    ...(backgroundColor
      ? { style: { '--cellBackground': backgroundColor } }
      : {}),
    tag: isHeader ? 'th' : 'td',
  });
};
