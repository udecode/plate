// The part of the screen that shows an element.
import { ancestors, required } from '../../dom/layout';

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
/** All that looks at sizes around pages, each with what makes it look. */
export const watched = new Map<ResizeObserver, () => void>();
let isResting = false;
/**
 * Runs something when elements have other sizes, before those are painted. It returns true when it drew, which can give
 * what holds the elements another size too. A browser tells that no sooner than in the next frame, and reports an error
 * for it. So nothing looks at sizes until then, new pages included, and each first look tells the size again.
 */
export function onSizes(
  { ownerDocument }: Element,
  els: () => Iterable<Element>,
  run: (entries: readonly ResizeObserverEntry[]) => unknown
) {
  const win = required(ownerDocument.defaultView);
  const sizes = new win.ResizeObserver((entries) => {
    if (!run(entries)) return;
    for (const each of watched.keys()) each.disconnect();
    isResting = true;
    win.requestAnimationFrame(() => {
      isResting = false;
      for (const look of watched.values()) look();
    });
  });
  const look = () => {
    for (const el of isResting ? [] : els()) sizes.observe(el);
  };
  watched.set(sizes, look);
  look();
  const stop = () => {
    watched.delete(sizes);
    sizes.disconnect();
  };
  return { sizes, stop };
}

/** Follows what holds an element: how it cuts the element off, and when that can have changed. */
export class Screen {
  #holders: ReadonlyArray<{
    readonly el: Element;
    readonly x: boolean;
    readonly y: boolean;
  }> = [];
  readonly #el: HTMLElement;
  constructor(el: HTMLElement, changed: () => unknown, signal: AbortSignal) {
    this.#el = el;
    const page = el.ownerDocument;
    const win = required(page.defaultView);
    this.#look();
    signal.addEventListener(
      'abort',
      onSizes(el, () => [el, ...this.#holders.map((at) => at.el)], changed).stop
    );
    const onScroll = (event: Event) => {
      const target = event.target as Node;
      if (target === page || target.contains(el)) changed();
    };
    const again = () => {
      this.#look();
      changed();
    };
    const root = el.getRootNode();
    for (const each of new Set([win, root])) {
      each.addEventListener('scroll', onScroll, {
        capture: true,
        passive: true,
        signal,
      });
    }
    win.addEventListener('resize', again, { signal });
    for (const type of ['transitionend', 'animationend']) {
      page.addEventListener(type, again, { capture: true, signal });
    }
  }
  #look() {
    const { body, documentElement } = this.#el.ownerDocument;
    this.#holders = ancestors(this.#el).flatMap((el) => {
      if ([this.#el, body, documentElement].includes(el)) return [];
      const { overflowX, overflowY } = getComputedStyle(el);
      return { el, x: overflowX !== 'visible', y: overflowY !== 'visible' };
    });
  }
  /** What is left of the window after everything that cuts the element off. */
  clip(): Rect {
    const { clientWidth, clientHeight } =
      this.#el.ownerDocument.documentElement;
    let [left, top, right, bottom] = [0, 0, clientWidth, clientHeight];
    for (const { el, x, y } of this.#holders) {
      const box = el.getBoundingClientRect();
      if (x) {
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (y) {
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
    }
    return {
      left,
      top,
      right: Math.max(left, right),
      bottom: Math.max(top, bottom),
    };
  }
}
