import type { InkBox } from '../../../features/ink/lib/inkMatch.internal';
import {
  INK_MOVE_TOLERANCE,
  type InkLayerOrigin,
  type InkMeasuredBlock,
  measureInkBlock,
} from './inkMeasure.internal';
import { type InkLayoutChange, keepsLayouts } from './inkWatch.internal';

const near = (a: number, b: number) => Math.abs(a - b) <= INK_MOVE_TOLERANCE;

export const createInkLayouts = () => {
  let kept = new WeakMap<Element, InkMeasuredBlock>();

  return {
    changed: (change: InkLayoutChange, within?: Element) => {
      if (change === 'scroll') {
        if (!within) return;
        for (
          let node: Element | null = within;
          node;
          node = node.parentElement
        ) {
          kept.delete(node);
        }

        return;
      }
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
    lines: (element: Element) => kept.get(element)?.lines,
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
        near(entry.box.width, box.width) &&
        near(entry.box.height, box.height)
      ) {
        return entry.movedTo(box, origin);
      }

      const measured = measureInkBlock(element, text, origin);

      if (measured) kept.set(element, measured);
      else if (fresh) kept.delete(element);

      return measured;
    },
  };
};
