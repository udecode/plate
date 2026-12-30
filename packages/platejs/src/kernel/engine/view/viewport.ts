// Which rows are on the page, and how tall the gaps between them are. The first row to show is read from what is on the
// page now, and the page is filled until measured rows reach its end. A wrong estimate then costs a round of drawing and
// never leaves an empty page.
import type { Doc, NodeKey, Point, Span } from '../../model';
import type { Coverage, RowCounts, ViewportPolicy } from '../../view/types';
import { ordered, point, required, span } from './edit';
import { type Row, blockAt } from './rows';

export function parent(el: Element) {
  return el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null;
}
export function ancestors(host: HTMLElement) {
  const win = required(host.ownerDocument.defaultView);
  const clipping: Element[] = [];
  for (let el: Element | null = host; el; el = parent(el)) {
    if (/auto|scroll|clip|hidden/.test(win.getComputedStyle(el).overflow)) {
      clipping.push(el);
    }
  }
  return clipping;
}

/** A row on the page, or a gap that stands for `n` rows. */
interface Piece {
  readonly el: HTMLElement;
  readonly from: number;
  readonly n: number;
  readonly key?: NodeKey;
}

export class Viewport {
  scroller: Element;
  rows: Row[] = [];
  spans: Span[] = [];
  counts: RowCounts = { visible: 0, overscan: 0, pinned: 0 };
  /** What the policy collapsed. */
  collapsed: readonly Coverage[] = [];
  private folded: ReadonlyArray<readonly [from: number, to: number]> = [];
  private pieces: Piece[] = [];
  private readonly gaps: HTMLElement[] = [];
  private readonly watched = new Set<Element>();
  /** Heights of the rows on the page. */
  private heights = new Map<NodeKey, number>();
  /** Height of a row in general, and of the rows in the viewport. */
  private average: number;
  private nearby: number;
  private total = 0;
  private measured = 0;
  private count = 0;
  /** Parts of a pixel that it has not scrolled yet. */
  private rest = 0;
  /** The row at the top of the viewport, and where its top edge is relative to it. */
  private first: { index: number; y: number; key?: NodeKey } = {
    index: 0,
    y: 0,
  };
  /** How far the page was scrolled at the end of the last draw. */
  private scrolled = 0;
  private near: readonly [from: number, to: number] = [0, 0];
  readonly host: HTMLElement;
  readonly policy: ViewportPolicy | undefined;
  readonly root: string | undefined;
  constructor(
    host: HTMLElement,
    policy: ViewportPolicy | undefined,
    root: string | undefined
  ) {
    this.host = host;
    this.policy = policy;
    this.root = root;
    this.average = policy?.estimate ?? 24;
    this.nearby = this.average;
    this.scroller = this.locate();
  }
  /** Finds the element that scrolls the rows. A new style can change it. */
  locate() {
    const { host } = this;
    this.scroller =
      ancestors(host)[0] ?? host.ownerDocument.scrollingElement ?? host;
    return this.scroller;
  }
  /** The part of the page that shows rows. */
  frame() {
    const { scroller, host } = this;
    const win = required(host.ownerDocument.defaultView);
    if (scroller === host.ownerDocument.scrollingElement) {
      return new win.DOMRect(0, 0, win.innerWidth, win.innerHeight);
    }
    const { x, y, width } = scroller.getBoundingClientRect();
    return new win.DOMRect(x, y, width, scroller.clientHeight);
  }
  /**
   * Finds the first row in the viewport. Only when none is there, as after a jump, it is a guess inside a gap: a gap has
   * the height that its rows might have, so what the reader sees would move with it.
   */
  private look() {
    const { top, bottom } = this.frame();
    let guess: typeof this.first | undefined;
    for (const { el, from, n, key } of this.pieces) {
      const box = el.getBoundingClientRect();
      if (box.bottom <= top) continue;
      if (guess && box.top >= bottom) break;
      if (key) {
        this.first = { index: from, y: box.top - top, key };
        return;
      }
      const each = box.height / n;
      const skip =
        box.top < top ? Math.min(n - 1, Math.floor((top - box.top) / each)) : 0;
      guess ??= {
        index: this.after(from, skip),
        y: box.top + skip * each - top,
      };
    }
    if (guess) this.first = guess;
  }
  /** Scrolls so that a row is as far from the top of the viewport as it was. */
  private keep({ index, y, key } = this.first) {
    const row = this.rows.find((each) =>
      key ? each.key === key : each.index === index
    );
    if (!row) return;
    const moved = row.host.getBoundingClientRect().top - this.frame().top - y;
    if (!moved) return;
    // Some browsers scroll by whole pixels only. The rest waits for the next time, so it does not add up.
    const by = Math.round(moved + this.rest);
    this.rest += moved - by;
    if (by) this.scroller.scrollTop += by;
  }
  /** Finds the first visible row, and returns a function that puts it back after a draw. */
  anchor() {
    if (!this.policy) return null;
    this.look();
    const { first } = this;
    return () => {
      this.keep(first);
    };
  }
  /** Takes back what rows above the viewport moved by growing since the last draw. */
  steady() {
    if (this.policy && this.scroller.scrollTop === this.scrolled) this.keep();
  }
  /** Remembers what the viewport shows now that a draw is done. */
  settle() {
    if (!this.policy) return;
    this.look();
    this.scrolled = this.scroller.scrollTop;
  }
  /** The row `n` places after another, not counting collapsed ones. */
  private after(from: number, n: number) {
    let index = from + n;
    for (const [start, end] of this.folded) {
      if (start >= from && start <= index) index += end - start;
    }
    return index;
  }
  /** How many rows between two places are not collapsed. */
  private open(from: number, to: number) {
    let n = to - from;
    for (const [start, end] of this.folded) {
      n -= Math.max(0, Math.min(end, to) - Math.max(start, from));
    }
    return n;
  }
  private boundary(doc: Doc, index: number) {
    return doc.point([index], 0, this.root)?.pos ?? doc.size(this.root);
  }
  keyAt(doc: Doc, index: number) {
    const at = this.boundary(doc, index);
    const [first] = doc.nodes(
      span(point(at, this.root), point(at + 1, this.root, -1))
    );
    return first?.[0];
  }
  /** The ranges to draw. `again` is set when the last answer did not fill the page. */
  visible(
    doc: Doc,
    pins: readonly Point[],
    keys: readonly NodeKey[],
    again = false
  ) {
    const size = doc.size(this.root);
    this.folded = [];
    this.collapsed = [];
    if (!size) return [];
    const range = (start: number, end: number) =>
      span(point(start, this.root), point(end, this.root, -1));
    const { policy } = this;
    if (!policy) return [range(0, size)];
    let low = 0;
    let high = size;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (doc.point([mid], 0, this.root)) low = mid + 1;
      else high = mid;
    }
    this.count = low;
    const wanted = new Set<number>();
    const indexOf = (at: Point | undefined) =>
      at && at.root === this.root && at.pos <= size
        ? blockAt(doc, at)
        : undefined;
    const want = (at: Point | undefined) => {
      const index = indexOf(at);
      if (index !== undefined) wanted.add(index);
    };
    for (const at of pins) want(at);
    for (const key of [...keys, ...(policy.held?.() ?? [])]) {
      want(doc.node(key)?.at);
    }
    const frame = this.frame();
    if (policy.visible) {
      const covered = policy.visible(
        doc,
        frame,
        [...wanted].flatMap((index) => this.keyAt(doc, index) ?? [])
      );
      const folded: Array<[number, number]> = [];
      for (const { range: at, reason } of covered) {
        const { anchor, focus } = ordered(at);
        const from = indexOf(anchor);
        if (from === undefined || reason === 'virtualized') continue;
        const last = indexOf(focus) ?? this.count - 1;
        const to = last + Number(this.boundary(doc, last) < focus.pos);
        if (reason === 'app-collapse') folded.push([from, to]);
        else for (let i = from; i < to; i += 1) wanted.add(i);
      }
      let done = 0;
      this.folded = folded
        .sort((a, b) => a[0] - b[0])
        .flatMap(([from, to]) => {
          const start = Math.max(from, done);
          done = Math.max(done, to);
          return start < to ? [[start, to] as const] : [];
        });
      this.collapsed = covered.filter(
        ({ reason }) => reason === 'app-collapse'
      );
      // Something has to be on the page for the caret to go to.
      if (this.open(0, this.count) === 0) {
        this.folded = [];
        this.collapsed = [];
      }
    }
    const { overscan = 2 } = policy;
    const isOpen = (index: number) =>
      !this.folded.some(([from, to]) => from <= index && index < to);
    const start = Math.min(
      this.count - 1,
      indexOf(this.first.key && doc.node(this.first.key)?.at) ??
        this.first.index
    );
    const guess = again ? this.nearby : Math.max(this.nearby, this.average);
    const heightOf = (index: number) => {
      const key = this.keyAt(doc, index);
      return (key && this.heights.get(key)) ?? guess;
    };
    let from = start;
    for (
      let { y } = this.first, left = overscan;
      from > 0 && (y > 0 || left > 0);
    ) {
      from -= 1;
      if (!isOpen(from)) continue;
      if (y > 0) y -= heightOf(from);
      else left -= 1;
    }
    let to = start;
    for (
      let { y } = this.first;
      to < this.count && (y < (frame.height || 600) || to === start);
      to += 1
    ) {
      if (isOpen(to)) y += heightOf(to);
    }
    for (let left = overscan; left > 0 && to < this.count; to += 1) {
      if (isOpen(to)) left -= 1;
    }
    this.near = [from, to];
    for (let i = from; i < to; i += 1) wanted.add(i);
    const ranges: Span[] = [];
    for (const index of [...wanted].filter(isOpen).sort((a, b) => a - b)) {
      const begin = this.boundary(doc, index);
      const last = ranges.at(-1);
      const joins = last?.focus.pos === begin;
      if (joins) ranges.pop();
      ranges.push(
        range(joins ? last.anchor.pos : begin, this.boundary(doc, index + 1))
      );
    }
    return ranges;
  }
  layout(rows: Row[], put: (node: Node) => void) {
    this.rows = rows;
    this.pieces = [];
    let next = 0;
    let slot = 0;
    const gap = (to: number) => {
      const n = this.open(next, to);
      if (n <= 0) return;
      const el =
        this.gaps[slot] ?? this.host.ownerDocument.createElement('div');
      this.gaps[slot] = el;
      slot += 1;
      el.contentEditable = 'false';
      el.setAttribute('aria-hidden', 'true');
      el.style.height = `${n * this.average}px`;
      put(el);
      this.pieces.push({ el, from: next, n });
    };
    for (const { index, key, host } of rows) {
      gap(index);
      put(host);
      this.pieces.push({ el: host, from: index, n: 1, key });
      next = index + 1;
    }
    if (rows.length) gap(this.count);
    // The renderer skips gaps, so it does not remove one that is no longer needed.
    for (const el of this.gaps.splice(slot)) el.remove();
  }
  measure() {
    if (!this.policy) return;
    const boxes = this.rows.map(({ host }) => host.getBoundingClientRect());
    const heights = new Map<NodeKey, number>();
    for (const [i, { index, key, host }] of this.rows.entries()) {
      const box = required(boxes[i]);
      this.policy.measured?.(key, box);
      const style = () =>
        required(host.ownerDocument.defaultView).getComputedStyle(host);
      // The distance to the next row counts margins. A row before a gap has only its own.
      const height =
        this.rows[i + 1]?.index === index + 1
          ? required(boxes[i + 1]).top - box.top
          : box.height + (Number.parseFloat(style().marginBottom) || 0);
      if (height <= 0) continue;
      heights.set(key, height);
      const was = this.heights.get(key);
      this.total += height - (was ?? 0);
      if (was === undefined) this.measured += 1;
    }
    this.heights = heights;
    if (this.measured) this.average = this.total / this.measured;
  }
  /** Whether rows cover the viewport. Counts the rows on the page on the way. */
  filled() {
    if (!this.policy) return true;
    const { top, bottom } = this.frame();
    const counts = { visible: 0, overscan: 0, pinned: 0 };
    let isFull = true;
    let sum = 0;
    for (const { el, from, key } of this.pieces) {
      const box = el.getBoundingClientRect();
      const isShown = box.bottom > top + 1 && box.top < bottom - 1;
      if (!key) isFull &&= !isShown;
      else if (isShown) {
        counts.visible += 1;
        sum += this.heights.get(key) ?? 0;
      } else if (this.near[0] <= from && from < this.near[1]) {
        counts.overscan += 1;
      } else counts.pinned += 1;
    }
    if (sum) this.nearby = sum / counts.visible;
    this.counts = counts;
    return isFull;
  }
  /** A row can change height without the document changing, as when a component draws into it. */
  watch(observer: ResizeObserver) {
    if (!this.policy) return;
    const hosts = new Set<Element>(this.rows.map(({ host }) => host));
    for (const el of this.watched) {
      if (hosts.has(el)) continue;
      observer.unobserve(el);
      this.watched.delete(el);
    }
    for (const el of hosts) {
      if (this.watched.has(el)) continue;
      observer.observe(el, { box: 'border-box' });
      this.watched.add(el);
    }
  }
}
