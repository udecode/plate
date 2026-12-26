import type { Descendant, ElementNode } from '../core';
import { isUnsafeCssValue } from '../core/render-spec';
import { serializeAttrs } from './core-html';
import { canvasWhite } from './html-inline-style';
import { parseStyleDeclarations as parseCss } from './html-parse';

type SpanC = [number, number, number];
const MAX_C = 1000;
const MAX_R = 65_534;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const PRES = [
  ['borderStyle', 'border-style', ['horizontal', 'none']],
  ['density', 'density', ['compact']],
  ['layout', 'layout', ['wide', 'full']],
  ['stickyHeader', 'sticky-header', ['true']],
  ['stickyColumn', 'sticky-column', ['true']],
  ['striped', 'striped', ['true']],
] as const;

const tagOf = (e: Element) => (e.localName || e.tagName || '').toLowerCase();
const ga = (e: Element, k: string) => e.getAttribute(k) ?? undefined;
const pos = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const px = (v?: string, a?: string) => {
  const w = Number(/^([\d.]+)px$/i.exec(v ?? '')?.[1] ?? a);
  return pos(w) ? w : undefined;
};
const span = (v: string | undefined, max: number, zero = 1) => {
  const m = /^[\t\n\f\r ]*\+?(\d+)/.exec(v ?? '');
  return m ? Math.min(Number(m[1]) || zero, max) : 1;
};
const safeCss = (v?: string): v is string => Boolean(v && !isUnsafeCssValue(v));

function solveWidths(exact: Array<number | null>, spans: SpanC[]) {
  if (!spans.length) return exact;
  const w = [...exact];
  const cs = spans.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const kn = w.map(Boolean);
  for (let ch = true; ch;) {
    ch = false;
    for (const [s, n, t] of cs) {
      let miss = -1;
      let rest = t;
      for (let i = s; i < s + n; i += 1) {
        if (kn[i]) rest -= w[i] ?? 0;
        else if (miss < 0) miss = i;
        else {
          miss = -1;
          break;
        }
      }
      if (miss >= 0 && rest > 0) {
        w[miss] = rest;
        kn[miss] = true;
        ch = true;
      }
    }
  }
  for (let p = 0; p <= Math.max(64, w.length); p += 1) {
    let ok = true;
    for (const [s, n, t] of cs) {
      let res = t;
      let adj = 0;
      for (let i = s; i < s + n; i += 1) {
        res -= w[i] ?? 0;
        if (!exact[i]) adj += 1;
      }
      if (!adj || Math.abs(res) < 1e-7) continue;
      ok = false;
      for (let i = s; i < s + n; i += 1) {
        if (!exact[i]) w[i] = (w[i] ?? 0) + res / adj;
      }
    }
    if (ok) return w.some((v) => v !== null && !pos(v)) ? exact : w;
  }
  return exact;
}

export function decodeHtmlTable(
  table: Element,
  decodeBlocks: (cell: Element) => Descendant[],
  opts?: Readonly<{ cellType?: string; clipboard?: boolean; rowType?: string }>
): ElementNode {
  const rowType = opts?.rowType ?? 'tableRow';
  const cellType = opts?.cellType ?? 'tableCell';
  const groups: Element[][] = [];
  let direct: Element[] = [];
  const widths: Array<number | null> = [];
  const cs: SpanC[] = [];
  let work = 0;
  for (let c = table.firstElementChild; c; c = c.nextElementSibling) {
    const t = tagOf(c);
    if (t === 'tr') {
      if (!direct.length) groups.push(direct);
      direct.push(c);
    } else if (/^t(?:head|body|foot)$/.test(t)) {
      direct = [];
      groups.push(Array.from(c.children).filter((n) => tagOf(n) === 'tr'));
    } else if (t === 'colgroup' || t === 'col') {
      for (const col of t === 'col' ? [c] : Array.from(c.children)) {
        if (tagOf(col) !== 'col' || widths.length >= MAX_C) continue;
        const w = px(parseCss(ga(col, 'style')).width, ga(col, 'width'));
        for (
          let i = 0, n = span(ga(col, 'span'), MAX_C - widths.length);
          i < n;
          i += 1
        ) {
          widths.push(w ?? null);
        }
      }
    }
  }
  const children: ElementNode[] = [];
  for (const group of groups) {
    const occ: number[] = [];
    const rows = group.map((r) =>
      Array.from(r.children).filter((n) => /^t[dh]$/.test(tagOf(n)))
    );
    for (const [r, row] of group.entries()) {
      const height = px(parseCss(ga(row, 'style')).height, ga(row, 'height'));
      const cells: ElementNode[] = [];
      let col = 0;
      for (const [i, cell] of rows[r].entries()) {
        const st = parseCss(ga(cell, 'style'));
        const rowSpan = span(ga(cell, 'rowspan'), MAX_R, group.length - r);
        const count = Math.max(
          1,
          Math.min(
            span(ga(cell, 'colspan'), MAX_C),
            MAX_C - col - (rowSpan > 1 && rows[r + 1]?.length ? 1 : 0)
          )
        );
        let free = 0;
        while (col + free < MAX_C && free < count) {
          if (occ[col + free] > r) {
            col += free + 1;
            free = 0;
          } else free += 1;
        }
        if (!free) break;
        const colSpan = Math.min(
          free,
          Math.max(1, MAX_C - col - (rows[r].length - i - 1))
        );
        for (let j = col; j < col + colSpan; j += 1) occ[j] = r + rowSpan;
        while (widths.length < col + colSpan) widths.push(null);
        const width = px(st.width, ga(cell, 'width'));
        if (width && colSpan === 1) widths[col] ??= width;
        else if (width && work <= 10_000) {
          work += colSpan;
          cs.push([col, colSpan, width]);
        }
        const content = decodeBlocks(cell);
        const va = st['vertical-align'];
        const rawBg = st['background-color'] ?? st.background;
        const bg =
          opts?.clipboard && rawBg && canvasWhite(rawBg) ? undefined : rawBg;
        const borders: Record<string, unknown> = {};
        for (const s of SIDES) {
          const m = /^([\d.]+)px\s+(solid|dashed|dotted|double)\s+(.+)$/i.exec(
            st[`border-${s}`] ?? st.border ?? ''
          );
          if (m && pos(Number(m[1])) && safeCss(m[3])) {
            borders[s] = { color: m[3], style: m[2], width: Number(m[1]) };
            continue;
          }
          const ss = st[`border-${s}-style`]?.toLowerCase();
          const sw = px(st[`border-${s}-width`]);
          const sc = st[`border-${s}-color`];
          if (
            ss &&
            /^(?:solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(
              ss
            ) &&
            pos(sw)
          ) {
            borders[s] = {
              ...(safeCss(sc) && { color: sc }),
              style: ss,
              width: sw,
            };
          }
        }
        cells.push({
          children: content.length
            ? content
            : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: cellType,
          ...(tagOf(cell) === 'th' && { header: true }),
          ...(colSpan > 1 && { colSpan }),
          ...(rowSpan > 1 && { rowSpan }),
          ...((va === 'middle' || va === 'bottom') && { verticalAlign: va }),
          ...(safeCss(bg) && { backgroundColor: bg }),
          ...(Object.keys(borders).length && { borders }),
        });
        col += colSpan;
      }
      children.push({
        children: cells,
        type: rowType,
        ...(height && { height }),
      });
    }
  }
  const cw = work > 10_000 ? widths : solveWidths(widths, cs);
  const ml = px(parseCss(ga(table, 'style'))['margin-left']);
  const props: Record<string, unknown> = {};
  for (const [k, n, vs] of PRES) {
    const v = ga(table, `data-editor-html-${n}`);
    if (vs.some((x) => x === v)) props[k] = v === 'true' ? true : v;
  }
  return {
    children,
    type: 'table',
    ...props,
    ...(ml && { marginLeft: ml }),
    ...(cw.some(pos) && { columnWidths: cw }),
  };
}

export function encodeHtmlTableNode(
  node: ElementNode,
  content: string,
  useTbody = true
): string | undefined {
  const style: Record<string, string> = {};
  const attrs: Record<string, string> = {};
  if (node.type === 'table') {
    if (pos(node.marginLeft)) style.marginLeft = `${node.marginLeft}px`;
    for (const [k, n, vs] of PRES) {
      const v = String(node[k]);
      if (vs.some((x) => x === v)) attrs[`data-editor-html-${n}`] = v;
    }
    const cols = Array.isArray(node.columnWidths)
      ? node.columnWidths
          .slice(0, MAX_C)
          .map((w) => (pos(w) ? `<col style="width: ${w}px">` : '<col>'))
          .join('')
      : '';
    return `<table${serializeAttrs(undefined, undefined, style, attrs)}>${cols ? `<colgroup>${cols}</colgroup>` : ''}${useTbody ? `<tbody>${content}</tbody>` : content}</table>`;
  }
  if (node.type === 'tableRow' || node.type === 'tr') {
    if (pos(node.height)) style.height = `${node.height}px`;
    return `<tr${serializeAttrs(undefined, undefined, style)}>${content}</tr>`;
  }
  if (node.type !== 'tableCell' && node.type !== 'td' && node.type !== 'th') {
    return undefined;
  }
  const tag = node.header === true || node.type === 'th' ? 'th' : 'td';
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
    for (const s of SIDES) {
      const b = (
        node.borders as Record<
          string,
          { color?: string; style?: string; width?: number }
        >
      )[s];
      if (!b || !pos(b.width)) continue;
      const v = `${b.width}px ${b.style ?? 'solid'} ${b.color ?? 'currentColor'}`;
      if (!isUnsafeCssValue(v)) style[`border-${s}`] = v;
    }
  }
  if (pos(node.colSpan) && node.colSpan > 1) {
    attrs.colspan = String(Math.min(MAX_C, node.colSpan));
  }
  if (pos(node.rowSpan) && node.rowSpan > 1) {
    attrs.rowspan = String(Math.min(MAX_R, node.rowSpan));
  }
  return `<${tag}${serializeAttrs(attrs, undefined, style)}>${content}</${tag}>`;
}
