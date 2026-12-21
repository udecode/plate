import type { ContentBindings } from './content-events';
import { mountTapOrder } from './tap-order';
import {
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  isTrailingBlockScrollbarClick,
  type TrailingBlockPointerDown,
  tryFocusOrAppendTrailingBlockBelow,
} from './trailing-block';

export function bindContentPointer({ editor, el }: ContentBindings) {
  const stopTap =
    editor?.kit.pluginsByKey.has('authored') ||
    editor?.kit.pluginsByKey.has('comments')
      ? mountTapOrder(el.ownerDocument.defaultView)
      : undefined;
  let press: TrailingBlockPointerDown | null = null;
  const hasTrailing = Boolean(editor?.kit.pluginsByKey.has('trailingBlock'));
  const ac = new AbortController();
  if (hasTrailing) {
    el.addEventListener(
      'pointerdown',
      (ev) => {
        press = captureTrailingBlockPointerDown(ev, el);
      },
      { signal: ac.signal }
    );
  }
  return {
    destroy() {
      ac.abort();
      stopTap?.();
    },
    onClick(ev: Event) {
      if (!hasTrailing || !editor) return;
      const down = press;
      press = null;
      const m = ev as MouseEvent;
      if (
        isEligibleTrailingBlockClick(down, m, el) &&
        !isTrailingBlockScrollbarClick(el, m.clientX, m.clientY)
      ) {
        tryFocusOrAppendTrailingBlockBelow(editor, m.clientY);
      }
    },
  };
}
