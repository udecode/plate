import type { Descendant, ElementNode } from '../core';
import { isObj } from '../core/plugin-utils';
import { isUnsafeCssValue } from '../core/render-spec';
import { tagOf } from './engine/read';
import type { HtmlCss, HtmlShape } from './engine/write';
import { canvasWhite } from './html-inline-style';
import type { Css } from './html-parse.rules.internal';
import { OWN } from './properties';

/** The width of a cell that spans several columns: its first column, their number and the width. */
type SpannedWidth = readonly [start: number, count: number, width: number];
type Border = Readonly<{ color?: string; style?: string; width?: number }>;

const MAX_COLUMNS = 1000;
const MAX_ROWS = 65_534;
/** Solving more spans than this would cost more than the widths are worth. */
const MAX_WORK = 10_000;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const LOOKS = [
  ['borderStyle', 'border-style', ['horizontal', 'none']],
  ['density', 'density', ['compact']],
  ['layout', 'layout', ['wide', 'full']],
  ['stickyHeader', 'sticky-header', ['true']],
  ['stickyColumn', 'sticky-column', ['true']],
  ['striped', 'striped', ['true']],
] as const;

const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;
const isSafe = (value?: string): value is string =>
  Boolean(value && !isUnsafeCssValue(value));
const pixelsOf = (
  style?: string,
  attribute?: string | null
): number | undefined => {
  const pixels = Number(/^([\d.]+)px$/i.exec(style ?? '')?.[1] ?? attribute);
  return isPositive(pixels) ? pixels : undefined;
};
const spanOf = (value: string | null, max: number, all = 1): number => {
  const digits = /^[\t\n\f\r ]*\+?(\d+)/.exec(value ?? '')?.[1];
  return digits ? Math.min(Number(digits) || all, max) : 1;
};
const childrenOf = (parent: Element, tags: RegExp): Element[] => {
  const kids: Element[] = [];
  for (let kid = parent.firstElementChild; kid; kid = kid.nextElementSibling) {
    if (tags.test(tagOf(kid))) kids.push(kid);
  }
  return kids;
};

/** Finds the width of each column from cells that span several. */
const solveWidths = (
  exact: Array<number | null>,
  spans: SpannedWidth[]
): Array<number | null> => {
  if (!spans.length) return exact;
  const widths = [...exact];
  const isKnown = widths.map(Boolean);
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  for (let hasFound = true; hasFound;) {
    hasFound = false;
    for (const [start, count, width] of spans) {
      const open: number[] = [];
      let rest = width;
      for (let at = start; at < start + count; at += 1) {
        if (isKnown[at]) rest -= widths[at] ?? 0;
        else open.push(at);
      }
      if (open.length !== 1 || rest <= 0) continue;
      widths[open[0]] = rest;
      isKnown[open[0]] = true;
      hasFound = true;
    }
  }
  const rounds = Math.max(64, widths.length);
  for (let round = 0; round <= rounds; round += 1) {
    let isSolved = true;
    for (const [start, count, width] of spans) {
      let open = 0;
      let rest = width;
      for (let at = start; at < start + count; at += 1) {
        rest -= widths[at] ?? 0;
        if (!exact[at]) open += 1;
      }
      if (!open || Math.abs(rest) < 1e-7) continue;
      isSolved = false;
      for (let at = start; at < start + count; at += 1) {
        if (!exact[at]) widths[at] = (widths[at] ?? 0) + rest / open;
      }
    }
    if (isSolved) {
      return widths.some((width) => width !== null && !isPositive(width))
        ? exact
        : widths;
    }
  }
  return exact;
};

/** Reads borders. One without a width is hidden, but a copied page says that of all cells. */
const bordersOf = (css: Css, isClipboard: boolean): Record<string, Border> => {
  const borders: Record<string, Border> = {};
  for (const side of SIDES) {
    const short = /^([\d.]+)px\s+(solid|dashed|dotted|double)\s+(.+)$/i.exec(
      css[`border-${side}`] ?? css.border ?? ''
    );
    const given = Number(short?.[1]);
    const isRead = given > 0 || (given === 0 && !isClipboard);
    if (short && isRead && isSafe(short[3])) {
      borders[side] = { color: short[3], style: short[2], width: given };
      continue;
    }
    const style = css[`border-${side}-style`]?.toLowerCase() ?? '';
    const width = pixelsOf(css[`border-${side}-width`]);
    const color = css[`border-${side}-color`];
    if (
      width &&
      /^(?:solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(style)
    ) {
      borders[side] = { ...(isSafe(color) && { color }), style, width };
    }
  }
  return borders;
};

/** Reads a table, and places its cells as a browser does. */
export const readHtmlTable = (
  table: Element,
  {
    cellTypeOf,
    contentOf,
    cssOf,
    isClipboard,
    rowType,
  }: Readonly<{
    cellTypeOf: (isHeader: boolean) => string;
    contentOf: (cell: Element) => Descendant[];
    cssOf: (element: Element) => Css;
    isClipboard: boolean;
    rowType: string;
  }>
): ElementNode => {
  const groups: Element[][] = [];
  const columns: Element[] = [];
  let loose: Element[] | null = null;
  for (const part of childrenOf(
    table,
    /^(?:col|colgroup|t(?:body|foot|head|r))$/
  )) {
    const tag = tagOf(part);
    if (tag === 'col') columns.push(part);
    else if (tag === 'colgroup') columns.push(...childrenOf(part, /^col$/));
    else if (tag === 'tr') {
      if (!loose) groups.push((loose = []));
      loose.push(part);
    } else {
      groups.push(childrenOf(part, /^tr$/));
      loose = null;
    }
  }
  const widths: Array<number | null> = [];
  for (const column of columns) {
    const width = pixelsOf(cssOf(column).width, column.getAttribute('width'));
    const count = spanOf(
      column.getAttribute('span'),
      MAX_COLUMNS - widths.length
    );
    for (let at = 0; at < count && widths.length < MAX_COLUMNS; at += 1) {
      widths.push(width ?? null);
    }
  }
  const spans: SpannedWidth[] = [];
  let work = 0;
  const rows: ElementNode[] = [];
  for (const group of groups) {
    /** The row up to which each column is taken. */
    const taken: number[] = [];
    const cellsOf = group.map((row) => childrenOf(row, /^t[dh]$/));
    for (const [at, row] of group.entries()) {
      const cells: ElementNode[] = [];
      let column = 0;
      for (const [index, cell] of cellsOf[at].entries()) {
        const css = cssOf(cell);
        // A cell never reaches into the group of rows below its own.
        const rowSpan = spanOf(
          cell.getAttribute('rowspan'),
          group === groups.at(-1) ? MAX_ROWS : group.length - at,
          group.length - at
        );
        const isAboveCells = rowSpan > 1 && cellsOf[at + 1]?.length;
        const wanted = Math.max(
          1,
          Math.min(
            spanOf(cell.getAttribute('colspan'), MAX_COLUMNS),
            MAX_COLUMNS - column - (isAboveCells ? 1 : 0)
          )
        );
        let free = 0;
        while (column + free < MAX_COLUMNS && free < wanted) {
          if (taken[column + free] > at) {
            column += free + 1;
            free = 0;
          } else free += 1;
        }
        if (!free) break;
        const later = cellsOf[at].length - index - 1;
        const colSpan = Math.min(
          free,
          Math.max(1, MAX_COLUMNS - column - later)
        );
        for (let next = column; next < column + colSpan; next += 1) {
          taken[next] = at + rowSpan;
        }
        while (widths.length < column + colSpan) widths.push(null);
        const width = pixelsOf(css.width, cell.getAttribute('width'));
        if (width && colSpan === 1) widths[column] ??= width;
        else if (width && work <= MAX_WORK) {
          work += colSpan;
          spans.push([column, colSpan, width]);
        }
        const content = contentOf(cell);
        const isHeader = tagOf(cell) === 'th';
        const align = css['vertical-align'];
        const color = css['background-color'];
        const isPaper = isClipboard && color && canvasWhite(color);
        const borders = bordersOf(css, isClipboard);
        cells.push({
          children: content.length
            ? content
            : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: cellTypeOf(isHeader),
          ...(isHeader && { header: true }),
          ...(colSpan > 1 && { colSpan }),
          ...(rowSpan > 1 && { rowSpan }),
          ...((align === 'middle' || align === 'bottom') && {
            verticalAlign: align,
          }),
          ...(!isPaper && isSafe(color) && { backgroundColor: color }),
          ...(Object.keys(borders).length && { borders }),
        });
        column += colSpan;
      }
      const height = pixelsOf(cssOf(row).height, row.getAttribute('height'));
      rows.push({ children: cells, type: rowType, ...(height && { height }) });
    }
  }
  const columnWidths = work > MAX_WORK ? widths : solveWidths(widths, spans);
  const marginLeft = pixelsOf(cssOf(table)['margin-left']);
  const looks: Record<string, unknown> = {};
  for (const [key, name, values] of LOOKS) {
    const value = table.getAttribute(`${OWN}${name}`);
    if (values.some((known) => known === value)) {
      looks[key] = value === 'true' || value;
    }
  }
  return {
    children: rows,
    type: 'table',
    ...looks,
    ...(marginLeft && { marginLeft }),
    ...(columnWidths.some(isPositive) && { columnWidths }),
  };
};

const tableShape = (node: ElementNode): HtmlShape => {
  const { columnWidths, marginLeft } = node;
  const attributes: Record<string, string> = {};
  for (const [key, name, values] of LOOKS) {
    const value = String(node[key]);
    if (values.some((known) => known === value)) {
      attributes[`${OWN}${name}`] = value;
    }
  }
  const columns = (Array.isArray(columnWidths) ? columnWidths : [])
    .slice(0, MAX_COLUMNS)
    .map((width) =>
      isPositive(width) ? `<col style="width: ${width}px">` : '<col>'
    )
    .join('');
  const group = columns && `<colgroup>${columns}</colgroup>`;
  return {
    attributes,
    css: isPositive(marginLeft) ? { 'margin-left': `${marginLeft}px` } : {},
    inner: (content) => `${group}<tbody>${content}</tbody>`,
    says: ['columnWidths', 'marginLeft', ...LOOKS.map(([key]) => key)],
    tag: 'table',
  };
};
const cellShape = (node: ElementNode): HtmlShape => {
  const { backgroundColor, borders, colSpan, rowSpan, verticalAlign } = node;
  const attributes: Record<string, string> = {};
  const css: Record<string, string> = {};
  if (typeof backgroundColor === 'string' && isSafe(backgroundColor)) {
    css['background-color'] = backgroundColor;
  }
  if (verticalAlign === 'middle' || verticalAlign === 'bottom') {
    css['vertical-align'] = verticalAlign;
  }
  for (const side of isObj(borders) ? SIDES : []) {
    const border = (borders as Readonly<Record<string, Border>>)[side];
    if (!isObj(border)) continue;
    const { color = 'currentColor', style = 'solid', width = 1 } = border;
    const line = `${width}px ${style} ${color}`;
    if (isSafe(line)) css[`border-${side}`] = line;
  }
  if (isPositive(colSpan) && colSpan > 1) {
    attributes.colspan = String(Math.min(MAX_COLUMNS, colSpan));
  }
  if (isPositive(rowSpan) && rowSpan > 1) {
    attributes.rowspan = String(Math.min(MAX_ROWS, rowSpan));
  }
  return {
    attributes,
    css,
    says: [
      'backgroundColor',
      'borders',
      'colSpan',
      'header',
      'rowSpan',
      'verticalAlign',
    ],
    tag: node.header === true || node.type === 'th' ? 'th' : 'td',
  };
};

/** How a table, a row or a cell stands in HTML. */
export const tableShapeOf = (node: ElementNode): HtmlShape | null => {
  switch (node.type) {
    case 'table': {
      return tableShape(node);
    }
    case 'tableRow':
    case 'tr': {
      const { height } = node;
      const css: HtmlCss = isPositive(height) ? { height: `${height}px` } : {};
      return { css, says: ['height'], tag: 'tr' };
    }
    case 'tableCell':
    case 'td':
    case 'th': {
      return cellShape(node);
    }
    default: {
      return null;
    }
  }
};
