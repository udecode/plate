import type { Json } from '../core';
import type { Css } from './engine/read';

type SpannedWidth = readonly [start: number, count: number, width: number];
export type Border = Readonly<{
  color?: string;
  style?: string;
  width?: number;
}>;
const MAX_COLUMNS = 1000;
const MAX_ROWS = 65_534;
export const SIDES = ['top', 'right', 'bottom', 'left'] as const;
export const TABLE_LOOKS = [
  'borderStyle',
  'density',
  'layout',
  'stickyHeader',
  'stickyColumn',
  'striped',
];
export const attrName = (key: string) =>
  key.replace(/[A-Z]/g, '-$&').toLowerCase();

const isPos = (v: number | null): v is number =>
  v !== null && v > 0 && Number.isFinite(v);
export function createWidthSolver() {
  const spans: SpannedWidth[] = [];
  let work = 0;
  const maxWork = 10_000;
  return {
    add(start: number, count: number, width: number) {
      work += count;
      if (work <= maxWork) spans.push([start, count, width]);
    },
    finish(exact: Array<number | null>) {
      return work > maxWork ? exact : solveWidths(exact, spans);
    },
  };
}
const solveWidths = (
  exact: Array<number | null>,
  spans: SpannedWidth[]
): Array<number | null> => {
  if (!spans.length) return exact;
  const [widths, known] = [[...exact], exact.map(Boolean)];
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  for (let found = true; found;) {
    found = false;
    for (const [start, count, width] of spans) {
      const open: number[] = [];
      let rest = width;
      for (let at = start; at < start + count; at += 1) {
        if (known[at]) rest -= widths[at] ?? 0;
        else open.push(at);
      }
      if (open.length === 1 && rest > 0) {
        widths[open[0]] = rest;
        known[open[0]] = true;
        found = true;
      }
    }
  }
  for (let round = 0; round <= Math.max(64, widths.length); round += 1) {
    let solved = true;
    for (const [start, count, width] of spans) {
      let [open, rest] = [0, width];
      for (let at = start; at < start + count; at += 1) {
        rest -= widths[at] ?? 0;
        if (!exact[at]) open += 1;
      }
      if (!open || Math.abs(rest) < 1e-7) continue;
      solved = false;
      for (let at = start; at < start + count; at += 1) {
        if (!exact[at]) widths[at] = (widths[at] ?? 0) + rest / open;
      }
    }
    if (solved) {
      return widths.some((w) => w !== null && !isPos(w)) ? exact : widths;
    }
  }
  return exact;
};

const BORDER_STYLES = new Set([
  'dashed',
  'dotted',
  'double',
  'groove',
  'inset',
  'outset',
  'ridge',
  'solid',
]);
const readBorders = (css: Css, out: Props) => {
  let borders: Record<string, Border> | undefined;
  for (const s of SIDES) {
    const key = `border-${s}`;
    const stroke =
      css[key] ??
      css.border ??
      [css[`${key}-width`], css[`${key}-style`], css[`${key}-color`]].join(' ');
    const parts = stroke.trim().split(/\s+/);
    const widthMatch = /^([\d.]+)px$/i.exec(parts[0] ?? '');
    const style = parts[1]?.toLowerCase();
    if (
      widthMatch &&
      Number(widthMatch[1]) >= 0 &&
      style &&
      BORDER_STYLES.has(style)
    ) {
      borders ??= {};
      borders[s] = {
        width: Number(widthMatch[1]),
        style,
        color: parts.length > 2 ? parts.slice(2).join(' ') : undefined,
      };
    }
  }
  if (borders) out.borders = borders;
};

type Props = Record<string, Json>;
export function tableLayout(
  props: Props,
  read: (key: string) => string | null,
  solver?: ReturnType<typeof createWidthSolver>
) {
  const widths: Array<number | null> = [];
  const taken: number[] = [];
  let row = 0;
  let col = 0;

  for (const key of TABLE_LOOKS) {
    const value = read(attrName(key));
    if (value) props[key] = value === 'true' || value;
  }
  return {
    visit(el: Element, tag: string, css: Css, out: Props) {
      const size = (k: string) =>
        Number(/^([\d.]+)px$/i.exec(css[k] ?? '')?.[1] ?? el.getAttribute(k));
      const span = (k: string, max: number) =>
        Math.min(
          max,
          Math.max(1, Number.parseInt(el.getAttribute(k) ?? '', 10) || 1)
        );
      if (tag === 'col') {
        const w = size('width');
        for (let n = span('span', MAX_COLUMNS - widths.length); n > 0; n--) {
          widths.push(isPos(w) ? w : null);
        }
      } else if (tag === 'tr') {
        col = 0;
        row += 1;

        const h = size('height');
        if (isPos(h)) out.height = h;
      } else if (tag === 'td' || tag === 'th') {
        while (taken[col] > row) col += 1;
        const x = span('colspan', MAX_COLUMNS - col);
        if (x < 1) return false;
        const y =
          el.getAttribute('rowspan') === '0'
            ? (el.parentElement?.parentElement?.children.length ?? row) -
              row +
              1
            : span('rowspan', MAX_ROWS);

        const w = size('width');
        if (isPos(w)) {
          if (x === 1) widths[col] ??= w;
          else solver?.add(col, x, w);
        }
        for (const end = col + x; col < end; col++) {
          widths[col] ??= null;
          taken[col] = row + y;
        }
        if (x > 1) out.colSpan = x;
        if (y > 1) out.rowSpan = y;
        if (tag === 'th') out.header = true;
        const align = css['vertical-align'];
        if (/^(middle|bottom|top)$/.test(align)) out.verticalAlign = align;
        if (css['background-color']) {
          out.backgroundColor = css['background-color'];
        }
        readBorders(css, out);
      } else if (/^t(head|body|foot)$/.test(tag)) {
        row = 0;
        taken.length = 0;
      }
      return true;
    },
    finish() {
      const sizes = solver?.finish(widths) ?? widths;
      if (sizes.some(isPos)) props.columnWidths = sizes;
    },
  };
}
