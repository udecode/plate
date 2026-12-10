import type { InkBox } from '../../../features/ink/lib/inkMatch.internal';
import {
  INK_MOVE_TOLERANCE,
  type InkLayerOrigin,
  type InkMeasuredBlock,
  measureInkBlock,
} from './inkMeasure.internal';
import { type InkLayoutChange, keepsLayouts } from './inkWatch.internal';

const near = (a: number, b: number) => Math.abs(a - b) <= INK_MOVE_TOLERANCE;

type KeptLayout = Readonly<{
  layout: InkMeasuredBlock;
  scrollLeft: number;
  scrollTop: number;
}>;

export const createInkLayouts = () => {
  let kept = new WeakMap<Element, KeptLayout>();

  return {
    changed: (change: InkLayoutChange, within?: Element) => {
      if (keepsLayouts(change)) return;
      if (!within) {
        kept = new WeakMap();

        return;
      }
      for (let node: Element | null = within; node; node = node.parentElement) {
        kept.delete(node);
      }
      if (change === 'styles') {
        for (const inner of within.querySelectorAll('*')) kept.delete(inner);
      }
    },
    lines: (element: Element) => kept.get(element)?.layout.lines,
    measure: (
      element: Element,
      text: string,
      box: InkBox,
      origin: InkLayerOrigin,
      fresh = false
    ): InkMeasuredBlock | undefined => {
      const entry = fresh ? undefined : kept.get(element);

      if (
        entry &&
        near(entry.layout.box.width, box.width) &&
        near(entry.layout.box.height, box.height)
      ) {
        const dScrollX = element.scrollLeft - entry.scrollLeft;
        const dScrollY = element.scrollTop - entry.scrollTop;

        return entry.layout.movedTo(
          dScrollX !== 0 || dScrollY !== 0
            ? { ...box, left: box.left - dScrollX, top: box.top - dScrollY }
            : box,
          origin
        );
      }

      const measured = measureInkBlock(element, text, origin);

      if (measured) {
        kept.set(element, {
          layout: measured,
          scrollLeft: element.scrollLeft,
          scrollTop: element.scrollTop,
        });
      } else if (fresh) {
        kept.delete(element);
      }

      return measured;
    },
  };
};
