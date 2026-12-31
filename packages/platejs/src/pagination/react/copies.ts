// Copies of what the text has once and pages show again: the heads of a table that goes on, and the frame of a block that
// lies on several columns. Each function reads, and gives what is to be put on the page.
import type { NodeKey } from '../../core';
import type { MountedHost } from '../../core/mounted';
import { required } from '../../dom/layout';
import { sameItems } from './book';
import { type Desk, FURNITURE } from './desk';
import { headRows, rowAround } from './measure';
import type { Paged } from './paged';

const PLACED = [
  'position',
  'top',
  'left',
  'margin-top',
  'padding-bottom',
  'anchor-name',
  'clip-path',
];
/** Takes everything off a copy that only holds for the element itself. What styles ask for stays. */
const plain = <T extends Element>(copy: T): T => {
  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of el.getAttributeNames()) {
      if (
        /^(data-(editor-node-key|page-.*)|id|name|contenteditable|tabindex)$/.test(
          name
        )
      ) {
        el.removeAttribute(name);
      }
    }
    for (const name of PLACED) (el as HTMLElement).style?.removeProperty(name);
  }
  return copy;
};
const bare = <T extends Element>(el: T) => plain(el.cloneNode(false) as T);
/** An element inside of copies of all that is around it, up to its row, which styles can ask for. */
const inside = (host: HTMLElement, el: Element, copy: HTMLElement) => {
  const row = rowAround(host, el);
  let out = copy;
  for (let up = el; up !== row && up.parentElement;) {
    up = up.parentElement;
    const around = bare(up as HTMLElement);
    around.style.cssText = 'display:contents';
    around.append(out);
    out = around;
  }
  return out;
};
/** Makes all copies of one kind. It writes nothing, so that they cost one layout together. */
export type Read = (
  mounted: MountedHost<HTMLElement>,
  paged: Paged,
  sight: Desk['sight']
) => readonly HTMLElement[];
/** Puts copies on the desk. Those that are there already stay: new elements cost the browser a layout. */
export const show = (
  into: HTMLElement,
  { mounted, paged, sight }: Desk,
  read: Read
) => {
  const old = [...into.children];
  const now = (mounted && paged ? read(mounted, paged, sight) : []).map(
    (copy) => old.find((each) => each.isEqualNode(copy)) ?? copy
  );
  if (!sameItems(now, old)) into.replaceChildren(...now);
};
const layer = (
  { host }: MountedHost<HTMLElement>,
  css: string,
  made: readonly HTMLElement[]
) => {
  const el = host.ownerDocument.createElement('div');
  el.setAttribute(FURNITURE, '');
  el.style.cssText = `position:absolute;${css}`;
  el.append(...made);
  return el;
};

/** The first rows of the table that a boundary cuts, from the left edge of what holds the table on the screen. */
function headOf(
  { host }: MountedHost<HTMLElement>,
  paged: Paged,
  id: number,
  from: number
): HTMLElement[] {
  const start = host.querySelector(`[data-page-break="${id}"]`)?.closest('tr');
  const table = start?.closest('table');
  if (!start || !table) return [];
  const { zoom } = paged.places;
  const cells = [...start.cells].map((cell) => cell.getBoundingClientRect());
  const left = Math.min(...cells.map((c) => c.left));
  const right = Math.max(...cells.map((c) => c.right));
  const copy = bare(table);
  copy.style.cssText = `table-layout:fixed;width:${(right - left) / zoom}px;margin:0 0 0 ${(left - from) / zoom}px`;
  for (const tr of [...table.rows].slice(0, headRows(table))) {
    const twin = plain(tr.cloneNode(true) as HTMLTableRowElement);
    for (const [i, cell] of [...tr.cells].entries()) {
      twin.cells[i].style.cssText +=
        `;box-sizing:border-box;width:${cell.getBoundingClientRect().width / zoom}px`;
    }
    const section = bare(required(tr.parentElement));
    section.append(twin);
    copy.append(section);
  }
  // Styles must not take the last head for the end of the table.
  copy.append(host.ownerDocument.createElement('tbody'));
  return [inside(host, table, copy)];
}
/** What a block is drawn with, on one of the columns that it lies on: copies of the elements around its text. */
function frameOf(
  mounted: MountedHost<HTMLElement>,
  key: NodeKey,
  isFirst: boolean,
  isLast: boolean
): HTMLElement[] {
  const own = mounted.view.elementOf(key);
  if (!own) return [];
  const outer = own.getBoundingClientRect();
  const around: HTMLElement[] = [];
  let el =
    own.querySelector('[data-page-break],[data-page-run]') ??
    own.firstElementChild;
  for (; el; el = el === own ? null : el.parentElement) {
    if (mounted.closest(el)?.[0] === key && !el.closest('[data-page-run]')) {
      around.unshift(el as HTMLElement);
    }
  }
  return around.map((each) => {
    const box = each.getBoundingClientRect();
    const copy = bare(each);
    copy.style.cssText += `;display:block;position:absolute;margin:0;width:auto;min-width:0;max-width:none;height:auto;padding:0;box-sizing:border-box;inset:${isFirst ? box.top - outer.top : 0}px ${outer.right - box.right}px ${isLast ? outer.bottom - box.bottom : 0}px ${box.left - outer.left}px`;
    for (const side of [
      ...(isFirst ? [] : ['top']),
      ...(isLast ? [] : ['bottom']),
    ]) {
      copy.style.cssText += `;border-${side}:0;border-${side}-left-radius:0;border-${side}-right-radius:0`;
    }
    if (!/^t[dh]$/.test(each.localName)) return copy;
    // The column of a cell can decide how it looks.
    const row = bare(required(each.parentElement));
    row.style.cssText = 'display:contents';
    for (const cell of required(each.parentElement).children) {
      if (cell === each) break;
      const other = bare(cell as HTMLElement);
      other.style.cssText = 'display:none';
      row.append(other);
    }
    row.append(copy);
    return row;
  });
}
/** The frames of blocks that lie on several columns, below the text. */
export const frames: Read = (mounted, { looks }) =>
  looks
    .parts()
    .map(({ key, css, isFirst, isLast }) =>
      layer(mounted, css, frameOf(mounted, key, isFirst, isLast))
    );
/** The heads of tables that go on, over the pages in sight. */
export const heads: Read = (mounted, paged, [first, last]) => {
  const { book, breaks, places } = paged;
  const { layout, pages } = book;
  return Array.from(breaks.all).flatMap(([frame, { id }]) => {
    const height = layout.heads[frame];
    const page = layout.sheetNo(frame);
    if (!height || page < first || page > last) return [];
    const { left, top, width } = places.bodyOf(frame);
    // A row that pages cut is drawn on the first of its columns, with parts of its text on others.
    let start = frame;
    while (pages[start].start.part) start -= 1;
    const by = layout.offset(start).x - layout.offset(frame).x;
    const from = places.onScreen({ left: left + by, top, width, height });
    return layer(
      mounted,
      `left:${left}px;top:${top}px;width:${width}px;height:${height}px;overflow:clip`,
      headOf(mounted, paged, id, from.left)
    );
  });
};
