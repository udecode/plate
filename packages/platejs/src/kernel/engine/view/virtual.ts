// Which rows are on the page, and how tall the gaps between them are. The first row to show is read from what is on the
// page now, and the page is filled until measured rows reach its end. A wrong estimate then costs a round of drawing and
// never leaves an empty page.
import type { Doc, NodeKey, Point, Span } from '../../model';
import { firstNot } from '../../model/search';
import type { ViewportPolicy } from '../../view/types';
import { ordered, point, required, span } from './edit';
import type { View } from './index';
import { onPaper } from './paper';
import { type Row, blockAt } from './rows';
import { Viewport } from './viewport';

/** A row on the page, or a gap that stands for the rows from one up to another. */
interface Piece {
  readonly el: HTMLElement;
  readonly from: number;
  readonly to: number;
  readonly key?: NodeKey;
}

interface First {
  readonly index: number;
  readonly y: number;
  readonly key?: NodeKey | undefined;
  /** How far what the reader looks at has moved. */
  readonly moved?: (() => number | null) | null | undefined;
  /** Parts of a pixel that the page could not scroll before this row was found. */
  readonly rest?: number;
  /** With no row in the viewport, nothing says where the page was. */
  readonly isLost?: boolean;
}

const NONE = new Float64Array(0);
/** The heights of all rows, and where each of them starts. */
export class HeightMap {
  /** Height of a row that was never measured. It stays once some were, so a gap does not change under the reader. */
  declare usual: number;
  /** Rows that take no place. */
  #folded: ReadonlySet<number> = new Set();
  #isSure = false;
  #own = NONE;
  /**
   * A Fenwick tree of the heights, so that a new height or a sum reads one entry for each bit of the row count. It is
   * empty until the next sum.
   */
  #tree = NONE;
  constructor(usual: number) {
    this.usual = usual;
  }
  get(index: number, usual = this.usual) {
    return this.#own[index] || usual;
  }
  /** Keeps the height of each row that is now in another place, and of those that others came for one by one. */
  follow(
    runs: ReadonlyArray<readonly [number, number, number, number]>,
    count: number
  ) {
    const own = this.#own;
    const n = own.length;
    if (n === count && runs.every(([a, b, c, d]) => a === c && b === d)) return;
    this.#own = new Float64Array(count);
    this.#tree = NONE;
    let from = 0;
    let to = 0;
    for (const [a, b, c, d] of [...runs, [n, n, count, count] as const]) {
      this.#own.set(own.subarray(from, b - a === d - c ? b : a), to);
      from = b;
      to = d;
    }
  }
  fold(rows: ReadonlySet<number>) {
    if (!rows.size && !this.#folded.size) return;
    this.#folded = rows;
    this.#tree = NONE;
  }
  set(heights: ReadonlyArray<readonly [index: number, height: number]>) {
    let isNew = false;
    for (const [index, height] of heights) {
      // The same row reads a little differently at another place on the screen.
      if (Math.abs(this.get(index, 0) - height) < 0.1) continue;
      this.#add(index, height - this.get(index));
      this.#own[index] = height;
      isNew = true;
    }
    if (!this.#isSure && isNew) {
      this.#isSure = true;
      this.usual = heights.reduce((sum, [, h]) => sum + h, 0) / heights.length;
      this.#tree = NONE;
    }
    return isNew;
  }
  #add(index: number, by: number) {
    const tree = this.#tree;
    if (this.#folded.has(index)) return;
    for (let i = index + 1; i < tree.length; i += i & -i) {
      tree[i] = required(tree[i]) + by;
    }
  }
  /** The height of the first `n` rows. */
  sum(n: number) {
    if (!this.#tree.length) {
      this.#tree = new Float64Array(this.#own.length + 1);
      for (const i of this.#own.keys()) this.#add(i, this.get(i));
    }
    let sum = 0;
    for (let i = n; i; i &= i - 1) sum += required(this.#tree[i]);
    return sum;
  }
  /** The row at a height. */
  at(y: number) {
    return firstNot(this.#own.length, (i) => this.sum(i + 1) <= y);
  }
}

export class VirtualViewport extends Viewport {
  #pieces: Piece[] = [];
  readonly #gaps: HTMLElement[] = [];
  #watched = new Set<HTMLElement>();
  #observer: ResizeObserver | undefined;
  /** Shows every row, as for a printer. */
  #isFull = false;
  readonly #heights: HeightMap;
  /** Height of the rows in the viewport. */
  #nearby: number;
  #count = 0;
  /** The document that the heights are for. */
  #doc: Doc | undefined;
  /** Parts of a pixel that it has not scrolled yet. */
  #rest = 0;
  /** The row at the top of the viewport, and where its top edge is relative to it. */
  #first: First = { index: 0, y: 0 };
  /** The policy said which rows to draw. */
  #isKnown = false;
  /** How far the page was scrolled for the first row. */
  #scrolled = 0;
  #near: readonly [from: number, to: number] = [0, 0];
  readonly #policy: ViewportPolicy;
  constructor(
    host: HTMLElement,
    root: string | undefined,
    policy: ViewportPolicy
  ) {
    super(host, root);
    this.#policy = policy;
    this.#nearby = policy.estimate ?? 24;
    this.#heights = new HeightMap(this.#nearby);
  }
  /** Listens to what only a virtual view has to do itself. */
  override start(view: View) {
    this.#observer = new this.win.ResizeObserver(() => {
      this.steady();
      // The last draw knows the heights it made itself.
      view.settled(!this.measure() && this.filled());
    });
    const life = new AbortController();
    view.stops.push(() => {
      this.host.style.overflowAnchor = '';
      life.abort();
      this.#observer?.disconnect();
      // The next view in the host would take them for rows of its own.
      for (const el of this.#gaps) el.remove();
    });
    // The view keeps the rows still itself.
    this.host.style.overflowAnchor = 'none';
    // The browser prints what is on the page. Rows have other heights there, so the first one waits for the screen.
    this.#isFull = onPaper(this.win, life.signal, (isOn) => {
      this.#isFull = isOn;
      this.#scrolled = this.scroller.scrollTop;
      view.decorate();
    });
  }
  override reveal(at: Point) {
    this.#policy.reveal?.(at);
  }
  /**
   * Finds the first row in the viewport. Only when none is there, as after a jump, it is a guess inside a gap: a gap has
   * the height that its rows might have, so what the reader sees would move with it.
   */
  override look(aimed?: NodeKey) {
    const { scrollTop } = this.scroller;
    // Draws keep it where it is, so it stays the first one until the reader scrolls.
    if (
      !aimed &&
      scrollTop === this.#scrolled &&
      this.rows.some(({ key }) => key === this.#first.key)
    ) {
      return;
    }
    this.#scrolled = scrollTop;
    const { top, bottom } = this.frame();
    let guess: First | undefined;
    const aim = this.#pieces.filter(({ key }) => key && key === aimed);
    for (const { el, from, to, key } of [...aim, ...this.#pieces]) {
      const box = el.getBoundingClientRect();
      if (box.bottom <= top) continue;
      if (guess && box.top >= bottom) break;
      // Pages beside each other are not in the order of their rows.
      if (key && box.top < bottom) {
        const moved = this.#policy.mark?.(el, top);
        const y = box.top - top;
        this.#first = { index: from, y, key, moved, rest: this.#rest };
        return;
      }
      if (guess || key || this.#isKnown) continue;
      const at = this.#heights.at(
        this.#heights.sum(from) + Math.max(0, top - box.top)
      );
      const index = Math.min(to - 1, at);
      guess = { index, y: box.top + this.#tall(from, index) - top };
    }
    // A row that is far away says nothing about what is in the viewport.
    this.#first = guess ?? {
      ...this.#first,
      key: undefined,
      isLost: true,
    };
  }
  /** Scrolls so that a row is as far from the top of the viewport as it was. */
  override keep() {
    const { index, y, key, moved: by, rest = 0, isLost } = this.#first;
    const row = this.rows.find((each) =>
      key ? each.key === key : each.index === index
    );
    if (!row || isLost || this.#isFull) return;
    const box = row.host.getBoundingClientRect();
    // A page that hides the text has no place for it.
    if (!box.width) return;
    const now = box.top - this.frame().top;
    const moved = (by?.() ?? now - y) + rest;
    // Some browsers scroll by whole pixels only. The rest waits for the next time, so it does not add up.
    const whole = Math.round(moved);
    this.#rest = moved - whole;
    const { scroller } = this;
    const to = scroller.scrollTop + whole;
    if (whole) scroller.scrollTop = to;
    // At an end of the page it stops short of that, and something else is first then.
    this.#scrolled =
      Math.abs(scroller.scrollTop - to) < 1 ? scroller.scrollTop : -1;
    // A page break inside of the row can have moved its top from what the reader sees.
    if (by) this.#first = { ...this.#first, y: now - whole };
  }
  /** Takes back what rows above the viewport moved by growing since the last draw. */
  override steady() {
    if (this.scroller.scrollTop === this.#scrolled) this.keep();
  }
  /** The height of the rows from one up to another. */
  #tall(from: number, to: number) {
    return this.#heights.sum(to) - this.#heights.sum(from);
  }
  /** The ranges to draw. */
  override visible(doc: Doc, pins: readonly Point[], keys: readonly NodeKey[]) {
    const { root } = this;
    const { overscan = 2, visible, window } = this.#policy;
    const heights = this.#heights;
    const size = doc.size(root);
    const count = firstNot(size, (i) => !!doc.point([i], 0, root));
    this.#count = count;
    this.collapsed = [];
    if (!count) return [];
    if (doc !== this.#doc) {
      heights.follow(doc.splices(this.#doc ?? doc, root), count);
      this.#doc = doc;
    }
    const indexOf = (at: Point | undefined) =>
      at && at.root === root && at.pos <= size ? blockAt(doc, at) : undefined;
    const place = (key: NodeKey | undefined) =>
      indexOf(key && doc.node(key)?.at);
    const wanted = new Set([...pins.map(indexOf), ...keys.map(place)]);
    const frame = this.frame();
    const folded = new Set<number>();
    if (visible) {
      const covered = visible(
        doc,
        frame,
        [...wanted].flatMap(
          (i) => (i !== undefined && this.keyAt(doc, i)) || []
        )
      );
      for (const { range, reason } of covered) {
        const { anchor, focus } = ordered(range);
        const from = indexOf(anchor);
        if (from === undefined || reason === 'virtualized') continue;
        const last = indexOf(focus) ?? count - 1;
        const to = last + Number(this.boundary(doc, last) < focus.pos);
        const rows = reason === 'mounted' ? wanted : folded;
        for (let i = from; i < to; i += 1) rows.add(i);
      }
      // Something has to be on the page for the caret to go to.
      if (folded.size === count) folded.clear();
      else {
        this.collapsed = covered.filter((c) => c.reason === 'app-collapse');
      }
      heights.fold(folded);
    }
    const { index, key, y } = this.#first;
    /** Goes on from a place until rows fill the room and some more are there. */
    const grow = (from: number, by: -1 | 1, space: number) => {
      let row = from;
      let room = this.#isKnown ? 0 : space;
      let left = this.#isFull ? 1 / 0 : overscan;
      for (; (room > 0 || left > 0) && row >= 0 && row < count; row += by) {
        if (folded.has(row)) continue;
        if (room > 0) room -= heights.get(row, this.#nearby);
        else left -= 1;
      }
      return row;
    };
    const known = window?.(doc, frame.top, frame.bottom, this.#first) ?? [];
    const [first, last, ...others] = known.map(place);
    for (const other of others) wanted.add(other);
    this.#isKnown = first !== undefined && last !== undefined;
    const start = Math.min(count - 1, place(key) ?? index);
    const from = grow((first ?? start) - 1, -1, y) + 1;
    const to = grow(
      last === undefined ? start : last + 1,
      1,
      Math.max(1, frame.height - y)
    );
    this.#near = [from, to];
    for (let i = from; i < to; i += 1) wanted.add(i);
    const ranges: Span[] = [];
    for (const row of [...wanted].sort((a, b) => required(a) - required(b))) {
      if (row === undefined || folded.has(row)) continue;
      const begin = this.boundary(doc, row);
      const before = ranges.at(-1)?.focus.pos === begin && ranges.pop();
      ranges.push(
        span(
          before ? before.anchor : point(begin, root),
          point(this.boundary(doc, row + 1), root, -1)
        )
      );
    }
    return ranges;
  }
  override layout(rows: Row[], put: (node: Node) => void) {
    this.rows = rows;
    this.#pieces = [];
    const doc = required(this.#doc);
    let next = 0;
    let slot = 0;
    const gap = (to: number) => {
      if (next === to || (!this.#isKnown && this.#tall(next, to) < 1)) return;
      const el =
        this.#gaps[slot] ?? this.host.ownerDocument.createElement('div');
      this.#gaps[slot] = el;
      slot += 1;
      el.contentEditable = 'false';
      el.setAttribute('aria-hidden', 'true');
      put(el);
      this.#pieces.push({ el, from: next, to });
    };
    for (const row of rows) {
      const { key, host } = row;
      const index = required(blockAt(doc, required(doc.node(key)).at));
      row.index = index;
      gap(index);
      put(host);
      this.#pieces.push({ el: host, from: index, to: index + 1, key });
      next = index + 1;
    }
    if (rows.length) gap(this.#count);
    // The renderer skips gaps, so it does not remove one that is no longer needed.
    for (const el of this.#gaps.splice(slot)) el.remove();
    if (this.#policy.gaps?.(this.#gaps)) return;
    for (const { el, from, to, key } of this.#pieces) {
      if (!key) el.style.cssText = `height:${this.#tall(from, to)}px`;
    }
  }
  override measure() {
    // Paper has other heights than the screen.
    if (this.#isFull) return false;
    const heights: Array<[number, number]> = [];
    for (const [i, { el, from, key }] of this.#pieces.entries()) {
      if (!key) continue;
      const box = el.getBoundingClientRect();
      const next = this.#pieces[i + 1]?.el.getBoundingClientRect().top;
      this.#policy.measured?.(key, box);
      // The distance to what comes next counts margins.
      const height = (next ?? box.bottom) - box.top;
      if (height > 0) heights.push([from, height]);
    }
    return this.#heights.set(heights);
  }
  /** Whether rows cover the viewport. Counts the rows on the page on the way. */
  override filled() {
    const { top, bottom } = this.frame();
    const counts = { visible: 0, overscan: 0, pinned: 0 };
    const [first, last] = this.#near;
    let isFull = true;
    let sum = 0;
    this.shown = null;
    for (const { el, from, key } of this.#pieces) {
      const box = el.getBoundingClientRect();
      const isShown = box.bottom > top + 1 && box.top < bottom - 1;
      if (!key) isFull &&= !isShown || this.#isKnown;
      else if (isShown) {
        counts.visible += 1;
        sum += this.#heights.get(from);
        this.shown = [this.shown?.[0] ?? from, from];
      } else counts[first <= from && from < last ? 'overscan' : 'pinned'] += 1;
    }
    if (sum) this.#nearby = sum / counts.visible;
    this.counts = counts;
    return isFull;
  }
  /** A row can change height without the document changing, as when a component draws into it. */
  override watch() {
    const observer = required(this.#observer);
    const hosts = new Set([this.host, ...this.rows.map(({ host }) => host)]);
    for (const el of this.#watched) if (!hosts.has(el)) observer.unobserve(el);
    for (const el of hosts) {
      if (!this.#watched.has(el)) observer.observe(el, { box: 'border-box' });
    }
    this.#watched = hosts;
    this.#policy.watch?.(observer, hosts);
  }
}
