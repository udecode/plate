// Paper shows the pages of the screen. Each is a window of its own size onto a copy of the flow, so nothing is left
// for the browser to break, and no browser can break it in another place.
import { flushSync } from 'react-dom';

import { provide } from '../../core';
import { type MountedHost, viewFacet } from '../../core/mounted';
import { onPaper, required } from '../../dom/layout';
import { announcePaperCopy } from '../../dom/paper-copy';
import { DESK, deskOf, FURNITURE, printers } from './desk';
import { rowsOf, shellOf } from './measure';
import type { Paged } from './paged';

// `contain: strict` makes a page one piece: it is never cut, its overflow is not drawn and does not shrink the print.
const STYLE = `
@media screen{[data-paper]{position:absolute;left:-1e5px;top:0;visibility:hidden}}
@media print{
  html,body,:has([data-paper]){display:block!important;position:static!important;overflow:visible!important;width:auto!important;height:auto!important;margin:0!important;padding:0!important;transform:none!important;background:none!important;isolation:auto!important;visibility:visible!important}
  body :not(:has([data-paper]),[data-paper],[data-paper] *){display:none!important}
  [data-paper]{print-color-adjust:exact;-webkit-print-color-adjust:exact}
}
[data-paper]>section{contain:strict;position:relative;break-after:page}`;
type Area = { left: number; top: number; right: number; bottom: number };
const overlap = (a: Area, b: Area) =>
  a.left < b.right - 1 &&
  a.right > b.left + 1 &&
  a.top < b.bottom - 1 &&
  a.bottom > b.top + 1;
type Piece = { readonly el: HTMLElement; readonly area: Area };
/** What a sheet shows: things under the text and over it, notes, and the rows from the first to the last one. */
interface Shown {
  readonly under: Piece[];
  readonly over: Piece[];
  readonly notes: HTMLElement[];
  first: number;
  last: number;
}

/** Copies the pages for paper, next to the text. All rows have to be on the page. Returns what takes the copy away. */
function paper(mounted: MountedHost<HTMLElement>, paged: Paged): () => void {
  const { host } = mounted;
  const doc = host.ownerDocument;
  const desk = host.closest<HTMLElement>(`[${DESK}]`) ?? host;
  const from = desk.getBoundingClientRect();
  const scale = from.width / desk.offsetWidth || 1;
  const areaOf = (el: Element): Area => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return {
      left: (left - from.left) / scale,
      top: (top - from.top) / scale,
      right: (right - from.left) / scale,
      bottom: (bottom - from.top) / scale,
    };
  };
  const { layout } = paged.book;
  const { sheets } = layout;
  const areas = sheets.map(({ x, y, width, height }) => ({
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
  }));
  const shown = sheets.map((): Shown => ({
    under: [],
    over: [],
    notes: [],
    first: -1,
    last: -1,
  }));
  /** The sheets that something lies on. Each thing looks at the few sheets at its own height. */
  function* on(area: Area) {
    const [low, high] = layout.sheetsIn(area.top, area.bottom);
    for (let i = low; i <= high; i += 1) {
      if (overlap(area, areas[i])) yield shown[i];
    }
  }
  const rows: Piece[] = [];
  for (const el of rowsOf(host)) {
    const area = areaOf(el);
    const isNote = 'pageNote' in el.dataset;
    // Parts of a row on other pages are drawn away from its box.
    for (const part of [
      area,
      ...Array.from(
        el.querySelectorAll(isNote ? '[data-note-at]' : '[data-page-at]'),
        areaOf
      ),
    ]) {
      for (const page of on(part)) {
        if (isNote && page.notes.at(-1) !== el) page.notes.push(el);
        if (isNote) continue;
        if (page.first < 0) page.first = rows.length;
        page.last = rows.length;
      }
    }
    if (!isNote) rows.push({ el, area });
  }
  for (const el of desk.querySelectorAll<HTMLElement>(
    `[${FURNITURE}],[data-page-print]`
  )) {
    const piece = { el, area: areaOf(el) };
    const isUnder = !!(host.compareDocumentPosition(el) & 2);
    for (const page of on(piece.area)) {
      page[isUnder ? 'under' : 'over'].push(piece);
    }
  }
  const wraps = getComputedStyle(host);
  const all = areaOf(host);
  const text = {
    left: all.left + Number.parseFloat(wraps.paddingLeft),
    right: all.right - Number.parseFloat(wraps.paddingRight),
  };
  /** Rows in a copy of the element that holds the text, which gives them its style. */
  const copyOf = (kids: readonly HTMLElement[], x: number) => {
    const flow = shellOf(host);
    flow.style.cssText += `;left:${text.left - x}px;width:${text.right - text.left}px`;
    flow.append(...kids.map((el) => el.cloneNode(true)));
    return flow;
  };
  const out = doc.createElement('div');
  out.dataset.paper = '';
  out.inert = true;
  const papers = new Map<string, readonly [number, number, string]>();
  const flows: Array<{ flow: HTMLElement; top: number }> = [];
  const turns: Array<{ page: HTMLElement; height: number }> = [];
  for (const [i, { x, y, width, height }] of sheets.entries()) {
    // Firefox shrinks all pages when one is wider than the first, and Safari has one size of paper. So a wide page lies
    // on its side on the same paper, and browsers that can show it upright do.
    const isTurned =
      width > sheets[0].width &&
      width <= sheets[0].height &&
      height <= sheets[0].width;
    const [w, h] = isTurned ? [height, width] : [width, height];
    const name = `p${Math.round(w)}x${Math.round(h)}${isTurned ? 'turned' : ''}`;
    papers.set(name, [w, h, isTurned ? ';page-orientation:rotate-left' : '']);
    const piece = doc.createElement('section');
    piece.style.cssText = `width:${w}px;height:${h}px;page:${name}`;
    const page = isTurned ? piece.appendChild(doc.createElement('div')) : piece;
    if (isTurned) {
      page.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;transform-origin:0 0`;
      turns.push({ page, height });
    }
    const { under, over, notes, first, last } = shown[i];
    const lay = ({ el, area }: Piece) => {
      const copy = el.cloneNode(true) as HTMLElement;
      copy.style.cssText += `;position:absolute;inset:auto;margin:0;box-sizing:border-box;position-anchor:auto;left:${area.left - x}px;top:${area.top - y}px;width:${area.right - area.left}px;height:${area.bottom - area.top}px`;
      page.append(copy);
    };
    under.forEach(lay);
    if (first >= 0) {
      const flow = copyOf(
        rows.slice(first, last + 1).map(({ el }) => el),
        x
      );
      page.append(flow);
      flows.push({ flow, top: rows[first].area.top - y });
    }
    // Notes say how far they are from the top of all text.
    if (notes.length) {
      const flow = copyOf(notes, x);
      flow.style.top = `${all.top - y}px`;
      page.append(flow);
    }
    over.forEach(lay);
    out.append(piece);
  }
  const style = doc.createElement('style');
  style.textContent = STYLE;
  out.append(style);
  desk.after(out);
  // A CSS `zoom` on the copy draws the pages larger or smaller, and the sheets of paper follow.
  const zoom = out.currentCSSZoom ?? 1;
  style.textContent += [...papers]
    .map(([name, [w, h, turn]], i) => {
      const css = `{size:${w * zoom}px ${h * zoom}px;margin:0${turn}}`;
      return `${i ? '' : `@page${css}`}@page ${name}${css}`;
    })
    .join('');
  // The first row of a page keeps its margins, so where it lies is read, not worked out.
  const own = out.getBoundingClientRect().width / out.offsetWidth || 1;
  const starts = flows.map(
    ({ flow }) =>
      (required(flow.firstElementChild).getBoundingClientRect().top -
        flow.getBoundingClientRect().top) /
      own
  );
  flows.forEach(({ flow, top }, i) => {
    flow.style.top = `${top - starts[i]}px`;
  });
  for (const { page, height } of turns) {
    page.style.transform = `translate(${height}px) rotate(90deg)`;
  }
  return () => out.remove();
}
/**
 * Puts the pages on paper as the screen shows them, with their headers, footers, columns and notes. Without it the
 * browser flows the text alone over paper of the same size. A virtual view puts all of its rows on the page first,
 * since it hears of the print before this.
 */
export const pagedPrint = () =>
  provide(viewFacet, (view) => {
    const mounted = view as MountedHost<HTMLElement>;
    const { host } = mounted;
    if (printers.has(host)) return undefined;
    const page = required(host.ownerDocument.defaultView);
    let remove: (() => void) | null = null;
    const life = new AbortController();
    const end = () => {
      remove?.();
      remove = null;
    };
    printers.add(host);
    onPaper(page, life.signal, (isOn) => {
      end();
      const desk = deskOf(host);
      if (!isOn || !desk?.paged) return;
      const root = host.getRootNode() as Document | ShadowRoot;
      const isFocused = root.activeElement === host;
      desk.paged.reread();
      desk.isPrinted = true;
      flushSync(() => desk.look());
      announcePaperCopy(page, true);
      const free = paper(mounted, desk.paged);
      remove = () => {
        free();
        desk.isPrinted = false;
        flushSync(() => desk.look());
        announcePaperCopy(page, false);
        // The text is not drawn while the page has the styles of paper, and what is not drawn loses the focus.
        if (
          isFocused &&
          (!root.activeElement ||
            root.activeElement === host.ownerDocument.body)
        ) {
          host.focus({ preventScroll: true });
        }
      };
    });
    return () => {
      printers.delete(host);
      life.abort();
      end();
    };
  });
