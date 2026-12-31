// The rows on the page, and what scrolls them. All rows are there, unless a virtual viewport says otherwise.
import type { Doc, NodeKey, Point, Span } from '../../model';
import type { Coverage, RowCounts } from '../../view/types';
import { point, required, span } from './edit';
import type { View } from './index';
import { blocks, type Row } from './rows';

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

export class Viewport {
  scroller!: Element;
  rows: Row[] = [];
  spans: Span[] = [];
  counts: RowCounts = { visible: 0, overscan: 0, pinned: 0 };
  /** The first and the last row in the viewport. */
  shown: readonly [start: number, end: number] | null = null;
  /** What a policy collapsed. */
  collapsed: readonly Coverage[] = [];
  readonly host: HTMLElement;
  readonly root: string | undefined;
  readonly win: Window & typeof globalThis;
  constructor(host: HTMLElement, root: string | undefined) {
    this.host = host;
    this.win = required(host.ownerDocument.defaultView);
    this.root = root;
    this.locate();
  }
  /** Finds the element that scrolls the rows. A new style can change it. */
  locate() {
    const { host, win } = this;
    this.scroller =
      // One that only clips never moves.
      ancestors(host).find((el) =>
        /auto|scroll/.test(win.getComputedStyle(el).overflowY)
      ) ??
      host.ownerDocument.scrollingElement ??
      host;
  }
  /** The part of the page that shows rows. */
  frame() {
    const { scroller, host, win } = this;
    if (scroller === host.ownerDocument.scrollingElement) {
      return new win.DOMRect(0, 0, win.innerWidth, win.innerHeight);
    }
    const { x, y, width } = scroller.getBoundingClientRect();
    return new win.DOMRect(x, y, width, scroller.clientHeight);
  }
  boundary(doc: Doc, index: number) {
    return doc.point([index], 0, this.root)?.pos ?? doc.size(this.root);
  }
  keyAt(doc: Doc, index: number) {
    const at = doc.point([index], 0, this.root);
    return at && blocks(doc, at).next().value?.[0];
  }
  /** The ranges to draw. */
  visible(
    doc: Doc,
    _pins: readonly Point[],
    _keys: readonly NodeKey[]
  ): Span[] {
    const { root } = this;
    const size = doc.size(root);
    return size ? [span(point(0, root), point(size, root, -1))] : [];
  }
  /** Finds what the reader sees first, or the row that something scrolls to. */
  look(_to?: NodeKey) {}
  /** Puts that back where it was. */
  keep() {}
  /** Whether rows cover the viewport. Counts the rows on the page on the way. */
  filled() {
    return true;
  }
  start(_view: View) {}
  /** The same after something else than a draw moved it, unless the reader scrolled. */
  steady() {}
  layout(_rows: Row[], _put: (node: Node) => void) {}
  /** Whether a row has another height than before. */
  measure() {
    return false;
  }
  watch(_observer: ResizeObserver) {}
  reveal(_at: Point) {}
}
