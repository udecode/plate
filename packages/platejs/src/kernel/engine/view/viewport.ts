// The rows on the page, and what scrolls them. All rows are there, unless a virtual viewport says otherwise.
import type { Doc, NodeKey, Point, Span } from '../../model';
import type { Coverage, RowCounts } from '../../view/types';
import { point, required, span } from './edit';
import type { View } from './index';
import type { Row } from './rows';

export function trail(el: Element | null, stop?: Element | null) {
  const out: HTMLElement[] = [];
  for (
    let at = el;
    at && at !== stop;
    at = at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null
  ) {
    out.push(at as HTMLElement);
  }
  return out;
}
export function ancestors(host: HTMLElement, scroll?: boolean) {
  const win = required(host.ownerDocument.defaultView);
  return trail(host).filter((el) =>
    (scroll ? /auto|scroll/ : /auto|scroll|clip|hidden/).test(
      win.getComputedStyle(el)[scroll ? 'overflowY' : 'overflow']
    )
  );
}

/** Minimal DOM window surface: animation-frame hooks may be absent in linkedom/jsdom hosts. */
export type ViewWindow = Omit<
  Window & typeof globalThis,
  'cancelAnimationFrame' | 'requestAnimationFrame'
> & {
  readonly cancelAnimationFrame?: Window['cancelAnimationFrame'];
  readonly requestAnimationFrame?: Window['requestAnimationFrame'];
};

export class Viewport {
  found: Element | undefined;
  rows: Row[] = [];
  spans: Span[] = [];
  counts: RowCounts = { visible: 0, overscan: 0, pinned: 0 };
  /** The first and the last row in the viewport. */
  shown: readonly [start: number, end: number] | null = null;
  /** What a policy collapsed. */
  collapsed: readonly Coverage[] = [];
  readonly host: HTMLElement;
  readonly root: string | undefined;
  readonly win: ViewWindow;
  constructor(host: HTMLElement, root: string | undefined) {
    this.host = host;
    this.win = required(host.ownerDocument.defaultView);
    this.root = root;
  }
  /** To find it the page works out the styles around the host, so a view without a policy seldom asks. */
  get scroller() {
    const { host } = this;
    return (this.found ??=
      // One that only clips never moves.
      ancestors(host, true)[0] ?? host.ownerDocument.scrollingElement ?? host);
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
    return (
      at &&
      doc.blocks(span(at, point(this.boundary(doc, index + 1), this.root)))[0]
        ?.key
    );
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
