// Keeps the text after a page break in its place while an input method writes before it in the same block. Nothing is
// drawn again until the method is done, so a shorter first part would pull the first words of the next page up beside it.
import type { MountedHost } from '../../core/mounted';
import { elementAround, ends, required } from '../../dom/layout';
import { letterAt } from './measure';

interface Run {
  readonly el: HTMLElement;
  /** Its style, which it gets back. */
  readonly css: string;
  /** Where its first letter was, from the top left of the block, in the pixels of the document. */
  readonly x: number;
  readonly y: number;
}
interface Held {
  readonly block: HTMLElement;
  readonly runs: readonly Run[];
  readonly height: number;
  readonly css: string;
}

export function holdRuns(
  { host }: MountedHost<HTMLElement>,
  signal: AbortSignal
) {
  const page = host.ownerDocument;
  let held: Held | null = null;
  const textOf = (el: Element) =>
    page.createTreeWalker(el, 4).nextNode() as Text | null;
  /** The first letter of a run. The run itself also has a box at the forced break. */
  const startOf = (el: HTMLElement, block: HTMLElement) => {
    const text = textOf(el);
    const box = [...(text ? letterAt(text, 0) : el.getClientRects())].at(-1);
    const from = block.getBoundingClientRect();
    // Rectangles are in pixels of the screen, and a zoomed desk has larger ones than its styles say.
    const scale = host.getBoundingClientRect().width / host.offsetWidth || 1;
    return {
      x: ((box?.left ?? 0) - from.left) / scale,
      y: ((box?.top ?? 0) - from.top) / scale,
    };
  };
  const free = () => {
    if (!held) return;
    for (const { el, css } of held.runs) {
      el.style.cssText = css;
      delete el.dataset.pageHold;
    }
    held.block.style.cssText = held.css;
  };
  const end = () => {
    free();
    held = null;
  };
  host.addEventListener(
    'compositionstart',
    () => {
      end();
      const own = ends(host);
      if (!own) return;
      const [anchor, focus] = own;
      const range = page.createRange();
      range.setStart(...anchor);
      // Its ends are in the order of the text, whichever way it was selected.
      if (range.comparePoint(...focus) < 0) range.setStart(...focus);
      else range.setEnd(...focus);
      const { startContainer: from, endContainer: to } = range;
      const block = elementAround(from)?.closest<HTMLElement>(
        ':has([data-page-run]):not(span,a,strong,em)'
      );
      if (
        !block ||
        block === host ||
        !host.contains(block) ||
        !block.contains(to)
      ) {
        return;
      }
      // All that starts behind the first replaced letter can move, and also the start of the run that this letter is in.
      const runs = [
        ...block.querySelectorAll<HTMLElement>('[data-page-run]'),
      ].filter(
        (el) =>
          el.contains(from) || range.comparePoint(textOf(el) ?? el, 0) >= 0
      );
      if (runs.length) {
        held = {
          block,
          runs: runs.map((el) => ({
            el,
            css: el.style.cssText,
            ...startOf(el, block),
          })),
          height: block.offsetHeight,
          css: block.style.cssText,
        };
      }
    },
    { signal }
  );
  host.addEventListener(
    'input',
    () => {
      if (!held?.block.isConnected) return;
      free();
      const { block, runs, height } = held;
      for (const { el, x, y } of runs) {
        // The browser takes a run away when all of its text is replaced.
        if (!el.isConnected || !el.textContent) continue;
        let now = startOf(el, block);
        if (Math.abs(now.x - x) > 0.5) {
          el.dataset.pageHold = '';
          now = startOf(el, block);
        }
        if (Math.abs(now.y - y) > 0.01) {
          el.style.top = `${Number.parseFloat(el.style.top) - now.y + y}px`;
        }
      }
      const more = block.offsetHeight - height;
      if (more) {
        block.style.paddingBottom = `${Math.max(0, Number.parseFloat(getComputedStyle(block).paddingBottom) - more)}px`;
      }
    },
    { signal }
  );
  // Before the view reads what was written, on an element around the host. An input method that loses the focus does not
  // always say that it is done.
  for (const type of ['compositionend', 'compositioncancel']) {
    required(page.defaultView).addEventListener(type, end, {
      signal,
      capture: true,
    });
  }
  host.addEventListener('blur', end, { signal, capture: true });
  signal.addEventListener('abort', end);
}
