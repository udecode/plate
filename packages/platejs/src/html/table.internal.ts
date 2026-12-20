import {
  type Descendant,
  type ElementNode,
  isUnsafeCssValue,
  serializeAttrs,
} from '../core';
import { parseInlineStyleDecls } from '../core/paragraph-style';

type HtmlNode = HtmlElement | { readonly kind: 'text'; readonly text: string };
type HtmlElement = {
  readonly kind: 'element';
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: HtmlNode[];
};
type WidthConstraint = { start: number; count: number; total: number };
const maxColumns = 1000;
const maxRows = 65_534;
const span = (value: string | undefined, max: number, zero = 1) => {
  const match = /^[\t\n\f\r ]*\+?(\d+)/.exec(value ?? '');
  return match ? Math.min(Number(match[1]) || zero, max) : 1;
};
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;
const pixels = (value: string | undefined, attribute?: string) => {
  const css = /^([\d.]+)px$/i.exec(value ?? '');
  const width = Number(css?.[1] ?? attribute);
  return positive(width) ? width : undefined;
};

function solveWidths(exact: Array<number | null>, spans: WidthConstraint[]) {
  if (!spans.length) return exact;
  const widths = [...exact];
  const constraints = spans.sort(
    (a, b) => a.start - b.start || a.count - b.count || a.total - b.total
  );
  const known = widths.map(Boolean);
  while (true) {
    let changed = false;
    for (const { start, count, total } of constraints) {
      let missing = -1;
      let rest = total;
      for (let i = start; i < start + count; i++) {
        if (known[i]) rest -= widths[i] ?? 0;
        else if (missing < 0) missing = i;
        else {
          missing = -1;
          break;
        }
      }
      if (missing < 0 || rest <= 0) continue;
      widths[missing] = rest;
      known[missing] = true;
      changed = true;
    }
    if (!changed) break;
  }
  // With several unknowns, share each residual only among inferred columns.
  for (let pass = 0; pass <= Math.max(64, widths.length); pass++) {
    let converged = true;
    for (const { start, count, total } of constraints) {
      let residual = total;
      let adjustable = 0;
      for (let i = start; i < start + count; i++) {
        residual -= widths[i] ?? 0;
        if (!exact[i]) adjustable += 1;
      }
      if (!adjustable || Math.abs(residual) < 1e-7) continue;
      converged = false;
      for (let i = start; i < start + count; i++) {
        if (!exact[i]) widths[i] = (widths[i] ?? 0) + residual / adjustable;
      }
    }
    if (converged) {
      return widths.some((value) => value !== null && !positive(value))
        ? exact
        : widths;
    }
  }
  return exact;
}

function readCellStyle(style: Record<string, string>) {
  const verticalAlign = style['vertical-align'];
  const backgroundColor = style['background-color'] ?? style.background;
  const borders: Record<string, unknown> = {};
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const raw = style[`border-${side}`] ?? style.border;
    const match = /^([\d.]+)px\s+(solid|dashed|dotted|double)\s+(.+)$/i.exec(
      raw ?? ''
    );
    if (match && positive(Number(match[1])) && !isUnsafeCssValue(match[3])) {
      borders[side] = {
        width: Number(match[1]),
        style: match[2],
        color: match[3],
      };
    }
  }
  return {
    ...(verticalAlign === 'middle' || verticalAlign === 'bottom'
      ? { verticalAlign }
      : {}),
    ...(backgroundColor && !isUnsafeCssValue(backgroundColor)
      ? { backgroundColor }
      : {}),
    ...(Object.keys(borders).length ? { borders } : {}),
  };
}

const presentation = [
  ['borderStyle', 'border-style', ['horizontal', 'none']],
  ['density', 'density', ['compact']],
  ['layout', 'layout', ['wide', 'full']],
  ['stickyHeader', 'sticky-header', ['true']],
  ['stickyColumn', 'sticky-column', ['true']],
  ['striped', 'striped', ['true']],
] as const;

export function decodeHtmlTable(
  table: HtmlElement,
  decodeBlocks: (children: readonly HtmlNode[]) => Descendant[]
): ElementNode {
  const groups: HtmlElement[][] = [];
  let direct: HtmlElement[] = [];
  const widths: Array<number | null> = [];
  const constraints: WidthConstraint[] = [];
  let work = 0;
  for (const child of table.children) {
    if (child.kind !== 'element') continue;
    if (child.tag === 'tr') {
      if (!direct.length) groups.push(direct);
      direct.push(child);
    } else if (['thead', 'tbody', 'tfoot'].includes(child.tag)) {
      direct = [];
      groups.push(
        child.children.filter(
          (node): node is HtmlElement =>
            node.kind === 'element' && node.tag === 'tr'
        )
      );
    } else if (child.tag === 'colgroup' || child.tag === 'col') {
      for (const col of child.tag === 'col' ? [child] : child.children) {
        if (
          col.kind !== 'element' ||
          col.tag !== 'col' ||
          widths.length >= maxColumns
        ) {
          continue;
        }
        const width = pixels(
          parseInlineStyleDecls(col.attrs.style).width,
          col.attrs.width
        );
        const count = span(col.attrs.span, maxColumns - widths.length);
        for (let i = 0; i < count; i++) widths.push(width ?? null);
      }
    }
  }
  const children: ElementNode[] = [];
  for (const group of groups) {
    const occupied: number[] = [];
    const rows = group.map((row) =>
      row.children.filter(
        (node): node is HtmlElement =>
          node.kind === 'element' && (node.tag === 'td' || node.tag === 'th')
      )
    );
    for (const [r, row] of group.entries()) {
      const height = pixels(
        parseInlineStyleDecls(row.attrs.style).height,
        row.attrs.height
      );
      const cells: ElementNode[] = [];
      let col = 0;
      for (const [i, cell] of rows[r].entries()) {
        const { attrs } = cell;
        const style = parseInlineStyleDecls(attrs.style);
        const rowSpan = span(attrs.rowspan, maxRows, group.length - r);
        const requested = span(attrs.colspan, maxColumns);
        const reserve = rowSpan > 1 && rows[r + 1]?.length ? 1 : 0;
        const count = Math.max(
          1,
          Math.min(requested, maxColumns - col - reserve)
        );
        let free = 0;
        while (col + free < maxColumns && free < count) {
          if (occupied[col + free] > r) {
            col += free + 1;
            free = 0;
          } else free += 1;
        }
        if (!free) break;
        const colSpan = Math.min(
          free,
          Math.max(1, maxColumns - col - (rows[r].length - i - 1))
        );
        for (let j = col; j < col + colSpan; j++) occupied[j] = r + rowSpan;
        while (widths.length < col + colSpan) widths.push(null);
        const width = pixels(style.width, attrs.width);
        if (width && colSpan === 1) widths[col] ??= width;
        else if (width && work <= 10_000) {
          work += colSpan;
          constraints.push({ start: col, count: colSpan, total: width });
        }
        const content = decodeBlocks(cell.children);
        cells.push({
          type: 'tableCell',
          children: content.length
            ? content
            : [{ type: 'paragraph', children: [{ text: '' }] }],
          ...(cell.tag === 'th' ? { header: true } : {}),
          ...(colSpan > 1 ? { colSpan } : {}),
          ...(rowSpan > 1 ? { rowSpan } : {}),
          ...readCellStyle(style),
        });
        col += colSpan;
      }
      children.push({
        type: 'tableRow',
        children: cells,
        ...(height ? { height } : {}),
      });
    }
  }
  const columnWidths =
    work > 10_000 ? widths : solveWidths(widths, constraints);
  const marginLeft = pixels(
    parseInlineStyleDecls(table.attrs.style)['margin-left']
  );
  const props: Record<string, unknown> = {};
  for (const [key, name, values] of presentation) {
    const value = table.attrs[`data-editor-html-${name}`];
    if (values.some((v) => v === value)) {
      props[key] = value === 'true' ? true : value;
    }
  }
  return {
    type: 'table',
    children,
    ...props,
    ...(marginLeft ? { marginLeft } : {}),
    ...(columnWidths.some(positive) ? { columnWidths } : {}),
  };
}

export function encodeHtmlTableNode(
  node: ElementNode,
  content: string
): string | undefined {
  const style: Record<string, string> = {};
  const attrs: Record<string, string> = {};
  if (node.type === 'table') {
    if (positive(node.marginLeft)) style.marginLeft = `${node.marginLeft}px`;
    for (const [key, name, values] of presentation) {
      const value = String(node[key]);
      if (values.some((v) => v === value)) {
        attrs[`data-editor-html-${name}`] = value;
      }
    }
    const columns = Array.isArray(node.columnWidths)
      ? node.columnWidths
          .slice(0, maxColumns)
          .map((width) =>
            positive(width) ? `<col style="width: ${width}px">` : '<col>'
          )
          .join('')
      : '';
    const group = columns ? `<colgroup>${columns}</colgroup>` : '';
    return `<table${serializeAttrs(undefined, undefined, style, attrs)}>${group}<tbody>${content}</tbody></table>`;
  }
  if (node.type === 'tableRow') {
    if (positive(node.height)) style.height = `${node.height}px`;
    return `<tr${serializeAttrs(undefined, undefined, style)}>${content}</tr>`;
  }
  if (node.type !== 'tableCell') return undefined;
  const tag = node.header === true ? 'th' : 'td';
  const background = node.backgroundColor;
  if (typeof background === 'string' && !isUnsafeCssValue(background)) {
    style.background = background;
  }
  if (node.verticalAlign === 'middle' || node.verticalAlign === 'bottom') {
    style.verticalAlign = node.verticalAlign;
  }
  if (node.borders && typeof node.borders === 'object') {
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const border = (
        node.borders as Record<
          string,
          { color?: string; style?: string; width?: number }
        >
      )[side];
      if (!border || !positive(border.width)) continue;
      const value = `${border.width}px ${border.style ?? 'solid'} ${border.color ?? 'currentColor'}`;
      if (!isUnsafeCssValue(value)) style[`border-${side}`] = value;
    }
  }
  if (positive(node.colSpan) && node.colSpan > 1) {
    attrs.colspan = String(Math.min(maxColumns, node.colSpan));
  }
  if (positive(node.rowSpan) && node.rowSpan > 1) {
    attrs.rowspan = String(Math.min(maxRows, node.rowSpan));
  }
  return `<${tag}${serializeAttrs(attrs, undefined, style)}>${content}</${tag}>`;
}
