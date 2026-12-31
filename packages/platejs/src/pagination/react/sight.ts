// What a view that keeps only some rows on the page asks of the pages: which rows are in sight, how tall the gaps
// between them are, and the heights of rows that were never drawn.
import { type EditorState, type NodeKey, point } from '../../core';
import { required } from '../../dom/layout';
import { type Book, TINY } from './book';
import { letterAt, nextRow } from './measure';
import type { Paged } from './paged';
import { idle, Scout, type Seen } from './scout';
import { watched } from './screen';

/** What stands for rows that are not on the page. */
interface Gap {
  readonly el: HTMLElement;
  readonly tall: number;
}
/** The first and the last row that are drawn between two heights, from the top of the text on the first sheet. */
function rowsIn(
  { laid, layout, pages, rows }: Book,
  top: number,
  bottom: number
): readonly [number, number] | null {
  const { margin } = layout.sheetOf();
  const [a, b] = layout.sheetsIn(top + margin.top, bottom + margin.top);
  const [from, to] = [layout.sheets[a]?.first, layout.sheets[b]?.last];
  if (from === undefined || to === undefined) return null;
  const { homes, lasts, tops, ends, flow, talls } = layout;
  let low = 1 / 0;
  let high = -1;
  let near = -1;
  for (let f = from; f <= to; f += 1) {
    if (!layout.isText(f)) continue;
    const { block } = pages[f].start;
    if (near < 0) near = block;
    const { y } = layout.offset(f);
    for (let i = block; i < homes.length && homes[i] <= f; i += 1) {
      if (rows.held.has(laid[i])) continue;
      const head = homes[i] === f ? tops[i] : flow[f];
      const foot = lasts[i] === f ? ends[i] : flow[f] + talls[f];
      if (foot + y <= top || head + y >= bottom) continue;
      low = Math.min(low, i);
      high = Math.max(high, i);
    }
  }
  if (high >= 0) return [low, high];
  // Nothing but notes or empty paper is there.
  for (let f = from; near < 0 && f >= 0; f -= 1) {
    if (layout.isText(f)) near = pages[f].start.block;
  }
  return near < 0 ? null : [near, near];
}
/** Time to read rows for before the browser gets a turn. */
const SLICE = 8;

export class Sight {
  /** The part of the screen that shows rows, as heights in the text, and the rows that it takes. */
  #range: readonly [top: number, bottom: number] = [0, 0];
  #near: readonly [NodeKey, NodeKey, ...NodeKey[]] | null = null;
  #gapped: readonly Gap[] = [];
  readonly #talls = new WeakMap<HTMLElement, number>();
  #scout: Scout | null = null;
  readonly #seen = new Map<
    NodeKey,
    { readonly value: Seen['value']; readonly row: Seen | null }
  >();
  #next = 0;
  #stopReading: (() => void) | null = null;
  #sizes: ResizeObserver | null = null;
  readonly #book: Book;
  readonly #paged: Paged;
  constructor(paged: Paged) {
    this.#book = paged.book;
    this.#paged = paged;
    // Rows that are not on the page do not report that they have other letters now.
    paged.book.mounted.host.ownerDocument.fonts?.addEventListener(
      'loadingdone',
      () => paged.configure({}),
      { signal: paged.signal }
    );
    paged.signal.addEventListener('abort', () => {
      this.rest();
      if (!this.#sizes) return;
      // The view can stay without pages.
      watched.get(this.#sizes)?.();
      watched.delete(this.#sizes);
    });
    // A row that comes into sight has its boundary from the first draw on, so nothing below it moves.
    paged.looks.ahead = (state, page, key) => {
      const { isVirtual, laid, rows } = this.#book;
      if (!isVirtual || laid !== rows.order) return null;
      const made = paged.breaks.find(state, page, key, false);
      paged.breaks.all = new Map(paged.breaks.all).set(page, made);
      return made;
    };
  }
  /** The kernel looks at the rows on the page too. */
  watch(sizes: ResizeObserver, els: Iterable<Element>) {
    this.#sizes = sizes;
    watched.set(sizes, () => {
      for (const el of els) sizes.observe(el, { box: 'border-box' });
    });
  }
  /** How far the first visible letter of a row moves. */
  mark(el: HTMLElement, top: number): (() => number | null) | null {
    const {
      mounted: { view, host },
      state,
    } = this.#book;
    if (!state || !this.#paged.width || el.getBoundingClientRect().top >= top) {
      return null;
    }
    const range = host.ownerDocument.createRange();
    const walk = host.ownerDocument.createTreeWalker(el, 4);
    const boxOf = (node: Text, i: number) => {
      letterAt(node, i, range);
      return range.getBoundingClientRect();
    };
    while (walk.nextNode()) {
      const node = walk.currentNode as Text;
      range.selectNodeContents(node);
      if (!node.length || range.getBoundingClientRect().bottom <= top + 1) {
        continue;
      }
      let low = 0;
      let high = node.length - 1;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (boxOf(node, mid).bottom <= top + 1) low = mid + 1;
        else high = mid;
      }
      const at = view.fromDOM(node, low, 1);
      const box = boxOf(node, low);
      if (!at || !box.height) continue;
      const anchor = state.doc.anchor(at);
      return () => {
        const now = this.#book.state?.doc.locate(anchor).pieces[0]?.anchor;
        const place = now && view.toDOM(point(now.pos, now.root, 1));
        if (
          place?.[0].nodeType !== 3 ||
          place[1] >= (place[0] as Text).length
        ) {
          return null;
        }
        return boxOf(place[0] as Text, place[1]).top - box.top;
      };
    }
    return null;
  }
  /** The rows to draw for a part of the screen. */
  window(
    doc: EditorState['doc'],
    top: number,
    bottom: number,
    first: { readonly key?: NodeKey | undefined; readonly y: number }
  ) {
    const book = this.#book;
    const {
      layout,
      rows,
      state,
      mounted: { host },
    } = book;
    book.isVirtual = true;
    if (!this.#paged.width || !state || !layout.sheets.length) {
      return (this.#near = null);
    }
    // Pages come after an edit. Until then the same rows are in sight.
    if (doc !== state.doc || book.laid !== rows.order) return this.#near;
    const box = host.getBoundingClientRect();
    const zoom = box.width / host.offsetWidth || 1;
    const seen =
      first.key && !rows.held.has(first.key) ? rows.at(first.key) : undefined;
    // New pages above can have moved all that the reader sees, and the view scrolls after it only once it is drawn.
    const zero =
      seen === undefined
        ? box.top
        : top + first.y - layout.topOfRow(seen) * zoom;
    this.#range = [(top - zero) / zoom, (bottom - zero) / zoom];
    const found = rowsIn(book, ...this.#range);
    if (!found) return (this.#near = null);
    const [low, high] =
      seen === undefined
        ? found
        : [Math.min(seen, found[0]), Math.max(seen, found[1])];
    const [a, b] = this.#sheets();
    const cited = book.pages
      .slice(layout.sheets[a].first, layout.sheets[b].last + 1)
      .flatMap(({ notes }) =>
        notes.flatMap(({ id }) => rows.notes.get(id) ?? [])
      );
    return (this.#near = [rows.order[low], rows.order[high], ...cited]);
  }
  /** The first and the last sheet in sight. */
  #sheets() {
    const { layout } = this.#book;
    const { margin } = layout.sheetOf();
    return layout.sheetsIn(
      this.#range[0] + margin.top,
      this.#range[1] + margin.top
    );
  }
  /** Rows in the text around something that stands for others. */
  #around(el: HTMLElement) {
    const { mounted, rows } = this.#book;
    const find = (side: 'previousElementSibling' | 'nextElementSibling') => {
      const gaps: HTMLElement[] = [];
      for (let at = nextRow(el, side); at; at = nextRow(at, side)) {
        const i = rows.at(mounted.closest(at)?.[0]);
        if (i !== undefined && !rows.held.has(rows.order[i])) {
          return { el: at, i, gaps };
        }
        if (this.#talls.has(at)) gaps.push(at);
      }
      return { el: null, i: -1, gaps };
    };
    return [
      find('previousElementSibling'),
      find('nextElementSibling'),
    ] as const;
  }
  /** How far the row below a gap is from the one above it, and how far it should be. Null for one that has no say. */
  #apart(el: HTMLElement, top: number) {
    const { layout, ruler } = this.#book;
    const [above, below] = this.#around(el);
    // Nothing comes after the last row, and the first of two around a note has the height of both.
    if (!below.el || above.gaps.length) return null;
    const at = above.el ? above.el.getBoundingClientRect().bottom : top;
    return {
      now: (below.el.getBoundingClientRect().top - at) / ruler.scale,
      want:
        layout.topOfRow(below.i) - (above.el ? layout.endOfRow(above.i) : 0),
      gaps: [el, ...below.gaps],
    };
  }
  /** Gives what stands for rows the height that puts the next row where it lies. False when no row lies on a page. */
  gaps(els: readonly HTMLElement[]) {
    const { layout, rows, laid, ruler, mounted } = this.#book;
    this.#gapped = [];
    if (!this.#paged.width || !layout.sheets.length) {
      for (const el of els) this.#talls.delete(el);
      return false;
    }
    for (const el of els) {
      if (this.#talls.has(el)) continue;
      el.style.cssText = 'height:1px';
      this.#talls.set(el, 1);
    }
    // Pages come right after an edit. Until then all stays where it is.
    if (laid !== rows.order) return true;
    ruler.begin();
    const { top } = mounted.host.getBoundingClientRect();
    this.#gapped = els.map((el) => {
      const apart = this.#apart(el, top);
      if (!apart) return { el, tall: 0 };
      const own = apart.gaps.reduce(
        (sum, each) => sum + required(this.#talls.get(each)),
        0
      );
      return { el, tall: own + apart.want - apart.now };
    });
    for (const { el, tall } of this.#gapped) {
      if (
        Math.abs(tall - required(this.#talls.get(el))) < TINY &&
        el.style.height
      ) {
        continue;
      }
      this.#talls.set(el, tall);
      el.style.cssText =
        tall === 0
          ? 'height:0'
          : tall < 1
            ? `height:1px;margin-top:${tall - 1}px`
            : `height:${tall}px`;
    }
    return true;
  }
  /** Whether rows that are on the page lie somewhere else now, or others are in sight. */
  get isAway() {
    const book = this.#book;
    const { layout, rows, mounted } = book;
    if (!layout.sheets.length || !this.#near) return layout.sheets.length > 0;
    const { top } = mounted.host.getBoundingClientRect();
    for (const { el } of this.#gapped) {
      const apart = this.#apart(el, top);
      if (apart && Math.abs(apart.now - apart.want) > 0.05) return true;
    }
    const found = rowsIn(book, ...this.#range);
    return (
      !!found &&
      !(
        found.every((i) => book.isHere(i)) &&
        this.#near.every((key) => {
          const i = rows.at(key);
          return i === undefined || book.isHere(i);
        })
      )
    );
  }
  /** The desk has to reach as far as the text before the view scrolls there. */
  grow() {
    const { mounted, layout, isVirtual } = this.#book;
    const desk =
      isVirtual && mounted.host.closest<HTMLElement>('[data-page-desk]');
    const height = Math.max(0, ...layout.sheets.map((s) => s.y + s.height));
    if (desk && height > desk.offsetHeight) desk.style.height = `${height}px`;
  }
  rest() {
    this.#stopReading?.();
    this.#stopReading = null;
    this.#next = 0;
    this.#seen.clear();
    this.#scout?.stop();
    this.#scout = null;
  }
  /** Reads rows that were never on the page in a drawing that nobody sees. */
  explore() {
    const { rows, state, isVirtual } = this.#book;
    if (
      !isVirtual ||
      this.#stopReading ||
      !state ||
      rows.known.size >= rows.order.length
    ) {
      return;
    }
    this.#next = 0;
    this.#stopReading = idle(() => this.#readAhead());
  }
  #scoutOf() {
    const { rows, options, layout, ruler, mounted } = this.#book;
    return new Scout(mounted, {
      width: ruler.width,
      cites: options.cites,
      css: (i) => {
        const key = rows.order[i];
        if (rows.held.has(key)) return this.#paged.looks.notes.hidden(key);
        const { left, right, width } = layout.column(rows.sections[i]);
        return left || right
          ? `margin-left:${left}px;margin-right:${right}px;max-width:${width}px`
          : undefined;
      },
      isHeld: (i) => rows.held.has(rows.order[i]),
      room: (i) => layout.roomOf(rows.sections[i]),
    });
  }
  #readAhead() {
    const book = this.#book;
    const { rows, state } = book;
    this.#stopReading = null;
    if (!this.#paged.width || !state) return;
    const isRead = (i: number) => {
      const key = rows.order[i];
      const value = book.valueOf(state, key);
      return (
        !value || rows.known.has(key) || this.#seen.get(key)?.value === value
      );
    };
    this.#scout ??= this.#scoutOf();
    const until = performance.now() + SLICE;
    const { length } = rows.order;
    while (this.#next < length && performance.now() < until) {
      if (isRead(this.#next)) {
        this.#next += 1;
        continue;
      }
      let to = this.#next + 1;
      while (to < length && to < this.#next + 10 && !isRead(to)) to += 1;
      const read = this.#scout.read(state, this.#next, to);
      for (const key of rows.order.slice(this.#next, to)) {
        this.#seen.set(key, {
          value: required(book.valueOf(state, key)),
          row: read.get(key) ?? null,
        });
      }
      this.#next = to;
    }
    if (this.#next < length) {
      this.#stopReading = idle(() => this.#readAhead());
      return;
    }
    // All at once, so that pages move no more than one time.
    for (const [key, { value, row }] of this.#seen) {
      if (rows.known.has(key) || book.valueOf(state, key) !== value) continue;
      const empty = { value, height: 0, units: [], places: [], rows: [] };
      rows.learn(key, row ?? { ...empty, before: 0 });
      const { margins } = this.#paged.looks;
      if (!row || margins.has(key)) continue;
      margins.set(key, { value, below: row.below });
    }
    this.rest();
    this.#paged.sync();
  }
}
