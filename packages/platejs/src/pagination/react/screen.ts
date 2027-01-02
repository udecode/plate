// The part of the screen that shows an element.
import {
  ancestors,
  listen,
  meet,
  required,
  stopAll,
  trail,
} from '../../dom/layout';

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

/**
 * Follows what cuts an element off, and runs `changed` when it can have changed. The result tells what is left of the
 * window. That can have less than no width or height.
 */
export function screenOf(
  el: HTMLElement,
  changed: () => unknown,
  signal: AbortSignal
) {
  const page = el.ownerDocument;
  const win = required(page.defaultView);
  const holders = () => ancestors(el).filter((each) => each !== el);
  const stops = [
    onSizes(el, () => [el, ...holders()], changed).stop,
    ...[...trail(el), win].map((at) => listen(at, 'scroll', changed)),
    listen(win, 'resize', changed),
    listen(page, 'transitionend', changed, true),
    listen(page, 'animationend', changed, true),
  ];
  signal.addEventListener('abort', () => stopAll(stops));
  return (): Rect => {
    const { clientWidth, clientHeight } = page.documentElement;
    return holders()
      .map((each): Rect => {
        const { overflowX, overflowY } = getComputedStyle(each);
        const { left, top, right, bottom } = each.getBoundingClientRect();
        const [x, y] = [overflowX, overflowY].map((how) =>
          how === 'visible' ? 1 / 0 : 0
        );
        // An axis on which nothing is cut off has no end.
        return {
          left: left - x,
          top: top - y,
          right: right + x,
          bottom: bottom + y,
        };
      })
      .reduce(meet, {
        left: 0,
        top: 0,
        right: clientWidth,
        bottom: clientHeight,
      });
  };
}
