// Scrolls while a drag that selects text is held at an edge of what shows it. Not every browser does that, and none
// selects rows that are not on the page yet.
import { provide } from '../core/facet';
import { viewFacet } from '../core/mounted';
import { rangeOf } from '../core/read';
import type { Mounted } from './focus';

/** How near to an edge a drag scrolls. */
const EDGE = 24;
/** It scrolls by its distance from there each time this many milliseconds pass, however often the screen draws. */
const STEP = 16;

const scrollerOf = (host: HTMLElement) => {
  let el: HTMLElement | null = host;
  while (
    el &&
    (el.scrollHeight <= el.clientHeight ||
      !/auto|scroll/.test(getComputedStyle(el).overflowY))
  ) {
    el = el.parentElement;
  }
  return el ?? host.ownerDocument.documentElement;
};

function watch(mounted: Mounted) {
  const { editor, foreign, host, root, view } = mounted;
  const win = host.ownerDocument.defaultView;
  if (!win) return undefined;
  const life = new AbortController();
  const { signal } = life;
  let last: PointerEvent | null = null;
  let isDown = false;
  let frame = 0;
  let drawn = 0;
  const pull = (now: number) => {
    const steps = Math.min((now - drawn) / STEP, 2);
    drawn = now;
    frame = 0;
    const { anchor, focus } = rangeOf(editor.selection) ?? {};
    if (!last || !anchor || anchor.root !== root) return;
    const scroller = scrollerOf(host);
    const isPage = scroller === host.ownerDocument.documentElement;
    const box = scroller.getBoundingClientRect();
    const [low, high] = isPage ? [0, win.innerHeight] : [box.top, box.bottom];
    const { clientX: x, clientY: y } = last;
    const by = Math.min(0, y - low - EDGE) + Math.max(0, y - high + EDGE);
    if (by) {
      scroller.scrollTop += by * steps;
      const inside = Math.max(box.left + 1, Math.min(box.right - 1, x));
      const at = view.hit(inside, by < 0 ? low + EDGE : high - EDGE);
      if (at && at.pos !== focus?.pos) {
        editor.update(
          (tx) => {
            const range = { anchor, focus: at };
            tx.step({ kind: 'selection', value: { kind: 'text', range } });
          },
          { save: false }
        );
      }
    }
    frame = win.requestAnimationFrame(pull);
  };
  const stop = () => {
    isDown = false;
    last = null;
  };
  host.addEventListener(
    'pointerdown',
    (event) => {
      stop();
      isDown = !event.button && !foreign.owns(event.composedPath());
    },
    { signal }
  );
  win.addEventListener(
    'pointermove',
    (event) => {
      if (!event.buttons) stop();
      if (!isDown) return;
      last = event;
      frame ||= win.requestAnimationFrame(pull);
    },
    { signal }
  );
  for (const name of ['pointerup', 'pointercancel']) {
    win.addEventListener(name, stop, { signal });
  }
  return () => {
    life.abort();
    win.cancelAnimationFrame(frame);
  };
}
/** Scrolls and selects while a drag is held at an edge, in views with all rows and in virtual ones. */
export const dragScroll = () =>
  provide(viewFacet, (mounted) => watch(mounted as Mounted));
