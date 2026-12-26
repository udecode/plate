import type { Descendant, ElementNode } from '../core';
import { isUnsafeCssValue } from '../core/render-spec';
import { isSafeStyleValue } from '../interchange/css-safety';
import { serializeAttrs } from './core-html';
import { parseStyleDeclarations as parseInlineStyleDecls } from './html-parse';

type HtmlNode = HtmlElement | { readonly kind: 'text'; readonly text: string };
type HtmlElement = {
  readonly attrs: Record<string, string>;
  readonly children: HtmlNode[];
  readonly kind: 'element';
  readonly tag: string;
};
type WidthConstraint = { count: number; start: number; total: number };

const MAX_COLS = 1000;
const MAX_ROWS = 65_534;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const PRESENTATION = [
  ['borderStyle', 'border-style', ['horizontal', 'none']],
  ['density', 'density', ['compact']],
  ['layout', 'layout', ['wide', 'full']],
  ['stickyHeader', 'sticky-header', ['true']],
  ['stickyColumn', 'sticky-column', ['true']],
  ['striped', 'striped', ['true']],
] as const;

const span = (value: string | undefined, max: number, zero = 1) => {
  const m = /^[\t\n\f\r ]*\+?(\d+)/.exec(value ?? '');
  return m ? Math.min(Number(m[1]) || zero, max) : 1;
};
const pos = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const px = (value: string | undefined, attr?: string) => {
  const w = Number(/^([\d.]+)px$/i.exec(value ?? '')?.[1] ?? attr);
  return pos(w) ? w : undefined;
};

function solveWidths(exact: Array<number | null>, spans: WidthConstraint[]) {
  if (!spans.length) return exact;
  const w = [...exact];
  const cs = spans.sort(
    (a, b) => a.start - b.start || a.count - b.count || a.total - b.total
  );
  const known = w.map(Boolean);
  for (let changed = true; changed;) {
    changed = false;
    for (const { count, start, total } of cs) {
      let missing = -1;
      let rest = total;
      for (let i = start; i < start + count; i += 1) {
        if (known[i]) rest -= w[i] ?? 0;
        else if (missing < 0) missing = i;
        else {
          missing = -1;
          break;
        }
      }
      if (missing < 0 || rest <= 0) continue;
      w[missing] = rest;
      known[missing] = true;
      changed = true;
    }
  }
  for (let pass = 0; pass <= Math.max(64, w.length); pass += 1) {
    let ok = true;
    for (const { count, start, total } of cs) {
      let res = total;
      let adj = 0;
      for (let i = start; i < start + count; i += 1) {
        res -= w[i] ?? 0;
        if (!exact[i]) adj += 1;
      }
      if (!adj || Math.abs(res) < 1e-7) continue;
      ok = false;
      for (let i = start; i < start + count; i += 1) {
        if (!exact[i]) w[i] = (w[i] ?? 0) + res / adj;
      }
    }
    if (ok) return w.some((v) => v !== null && !pos(v)) ? exact : w;
  }
  return exact;
}

export function decodeHtmlTable(
  table: HtmlElement,
  decodeBlocks: (
    children: readonly HtmlNode[],
    cell?: HtmlElement
  ) => Descendant[]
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
    } else if (/^t(?:head|body|foot)$/.test(child.tag)) {
      direct = [];
      groups.push(
        child.children.filter(
          (n): n is HtmlElement => n.kind === 'element' && n.tag === 'tr'
        )
      );
    } else if (child.tag === 'colgroup' || child.tag === 'col') {
      for (const col of child.tag === 'col' ? [child] : child.children) {
        if (
          col.kind !== 'element' ||
          col.tag !== 'col' ||
          widths.length >= MAX_COLS
        ) {
          continue;
        }
        const width = px(
          parseInlineStyleDecls(col.attrs.style).width,
          col.attrs.width
        );
        const count = span(col.attrs.span, MAX_COLS - widths.length);
        for (let i = 0; i < count; i += 1) widths.push(width ?? null);
      }
    }
  }
  const children: ElementNode[] = [];
  for (const group of groups) {
    const occupied: number[] = [];
    const rows = group.map((row) =>
      row.children.filter(
        (n): n is HtmlElement =>
          n.kind === 'element' && (n.tag === 'td' || n.tag === 'th')
      )
    );
    for (const [r, row] of group.entries()) {
      const height = px(
        parseInlineStyleDecls(row.attrs.style).height,
        row.attrs.height
      );
      const cells: ElementNode[] = [];
      let col = 0;
      for (const [i, cell] of rows[r].entries()) {
        const { attrs } = cell;
        const style = parseInlineStyleDecls(attrs.style);
        const rowSpan = span(attrs.rowspan, MAX_ROWS, group.length - r);
        const reserve = rowSpan > 1 && rows[r + 1]?.length ? 1 : 0;
        const count = Math.max(
          1,
          Math.min(span(attrs.colspan, MAX_COLS), MAX_COLS - col - reserve)
        );
        let free = 0;
        while (col + free < MAX_COLS && free < count) {
          if (occupied[col + free] > r) {
            col += free + 1;
            free = 0;
          } else {
            free += 1;
          }
        }
        if (!free) break;
        const colSpan = Math.min(
          free,
          Math.max(1, MAX_COLS - col - (rows[r].length - i - 1))
        );
        for (let j = col; j < col + colSpan; j += 1) occupied[j] = r + rowSpan;
        while (widths.length < col + colSpan) widths.push(null);
        const width = px(style.width, attrs.width);
        if (width && colSpan === 1) widths[col] ??= width;
        else if (width && work <= 10_000) {
          work += colSpan;
          constraints.push({ count: colSpan, start: col, total: width });
        }
        const content = decodeBlocks(cell.children, cell);
        const va = style['vertical-align'];
        const bg = style['background-color'] ?? style.background;
        const borders: Record<string, unknown> = {};
        for (const side of SIDES) {
          const shorthand = style[`border-${side}`] ?? style.border ?? '';
          const m = /^([\d.]+)px\s+(solid|dashed|dotted|double)\s+(.+)$/i.exec(
            shorthand
          );
          if (
            m &&
            pos(Number(m[1])) &&
            !isUnsafeCssValue(m[3]) &&
            isSafeStyleValue(m[3])
          ) {
            borders[side] = { color: m[3], style: m[2], width: Number(m[1]) };
            continue;
          }
          const sideStyle = style[`border-${side}-style`]?.toLowerCase();
          const sideWidth = px(style[`border-${side}-width`]);
          const sideColor = style[`border-${side}-color`];
          if (
            sideStyle &&
            /^(?:solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(
              sideStyle
            ) &&
            pos(sideWidth)
          ) {
            const safeColor =
              sideColor &&
              !isUnsafeCssValue(sideColor) &&
              isSafeStyleValue(sideColor)
                ? sideColor
                : undefined;
            borders[side] = {
              ...(safeColor ? { color: safeColor } : {}),
              style: sideStyle,
              width: sideWidth,
            };
          }
        }
        cells.push({
          children: content.length
            ? content
            : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'tableCell',
          ...(cell.tag === 'th' ? { header: true } : {}),
          ...(colSpan > 1 ? { colSpan } : {}),
          ...(rowSpan > 1 ? { rowSpan } : {}),
          ...(va === 'middle' || va === 'bottom' ? { verticalAlign: va } : {}),
          ...(bg && !isUnsafeCssValue(bg) && isSafeStyleValue(bg)
            ? { backgroundColor: bg }
            : {}),
          ...(Object.keys(borders).length ? { borders } : {}),
        });
        col += colSpan;
      }
      children.push({
        children: cells,
        type: 'tableRow',
        ...(height ? { height } : {}),
      });
    }
  }
  const columnWidths =
    work > 10_000 ? widths : solveWidths(widths, constraints);
  const marginLeft = px(
    parseInlineStyleDecls(table.attrs.style)['margin-left']
  );
  const props: Record<string, unknown> = {};
  for (const [key, name, values] of PRESENTATION) {
    const value = table.attrs[`data-editor-html-${name}`];
    if (values.some((v) => v === value)) {
      props[key] = value === 'true' ? true : value;
    }
  }
  return {
    children,
    type: 'table',
    ...props,
    ...(marginLeft ? { marginLeft } : {}),
    ...(columnWidths.some(pos) ? { columnWidths } : {}),
  };
}

export function encodeHtmlTableNode(
  node: ElementNode,
  content: string
): string | undefined {
  const style: Record<string, string> = {};
  const attrs: Record<string, string> = {};
  if (node.type === 'table') {
    if (pos(node.marginLeft)) style.marginLeft = `${node.marginLeft}px`;
    for (const [key, name, values] of PRESENTATION) {
      const value = String(node[key]);
      if (values.some((v) => v === value)) {
        attrs[`data-editor-html-${name}`] = value;
      }
    }
    const cols = Array.isArray(node.columnWidths)
      ? node.columnWidths
          .slice(0, MAX_COLS)
          .map((w) => (pos(w) ? `<col style="width: ${w}px">` : '<col>'))
          .join('')
      : '';
    return `<table${serializeAttrs(undefined, undefined, style, attrs)}>${cols ? `<colgroup>${cols}</colgroup>` : ''}<tbody>${content}</tbody></table>`;
  }
  if (node.type === 'tableRow') {
    if (pos(node.height)) style.height = `${node.height}px`;
    return `<tr${serializeAttrs(undefined, undefined, style)}>${content}</tr>`;
  }
  if (node.type !== 'tableCell') return undefined;
  const tag = node.header === true ? 'th' : 'td';
  if (
    typeof node.backgroundColor === 'string' &&
    !isUnsafeCssValue(node.backgroundColor)
  ) {
    style.background = node.backgroundColor;
  }
  if (node.verticalAlign === 'middle' || node.verticalAlign === 'bottom') {
    style.verticalAlign = node.verticalAlign;
  }
  if (node.borders && typeof node.borders === 'object') {
    for (const side of SIDES) {
      const b = (
        node.borders as Record<
          string,
          { color?: string; style?: string; width?: number }
        >
      )[side];
      if (!b || !pos(b.width)) continue;
      const val = `${b.width}px ${b.style ?? 'solid'} ${b.color ?? 'currentColor'}`;
      if (!isUnsafeCssValue(val)) style[`border-${side}`] = val;
    }
  }
  if (pos(node.colSpan) && node.colSpan > 1) {
    attrs.colspan = String(Math.min(MAX_COLS, node.colSpan));
  }
  if (pos(node.rowSpan) && node.rowSpan > 1) {
    attrs.rowspan = String(Math.min(MAX_ROWS, node.rowSpan));
  }
  return `<${tag}${serializeAttrs(attrs, undefined, style)}>${content}</${tag}>`;
}
