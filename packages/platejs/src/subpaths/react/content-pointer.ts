import { facet, trailingBlockClickFacet } from '../../core';
import type { ContentBindings } from './content-events';
import {
  captureTrailingBlockPointerDown,
  isEligibleTrailingBlockClick,
  isTrailingBlockScrollbarClick,
  type TrailingBlockPointerDown,
} from './trailing-block';

const TAP_ORDER_MOUNT_SYMBOL = Symbol.for('platejs.vnext.tapOrderMount');

export function bindContentPointer({ editor, el }: ContentBindings) {
  const mountTap = (
    globalThis as Record<
      symbol,
      | ((view: Window | null | undefined) => (() => void) | undefined)
      | undefined
    >
  )[TAP_ORDER_MOUNT_SYMBOL];
  const stopTap =
    mountTap &&
    (editor?.state.plugins.pluginKeys.has('authored') ||
      editor?.state.plugins.pluginKeys.has('comments'))
      ? mountTap(el.ownerDocument.defaultView)
      : undefined;
  let down: TrailingBlockPointerDown | null = null;
  const trailingClick = editor
    ? facet(editor, trailingBlockClickFacet)
    : undefined;
  const ac = new AbortController();
  if (trailingClick) {
    el.addEventListener(
      'pointerdown',
      (ev) => {
        down = captureTrailingBlockPointerDown(ev, el);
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
      if (!trailingClick || !editor) return;
      const prev = down;
      down = null;
      const m = ev as MouseEvent;
      if (
        isEligibleTrailingBlockClick(prev, m, el) &&
        !isTrailingBlockScrollbarClick(el, m.clientX, m.clientY)
      ) {
        trailingClick(editor, m.clientY);
      }
    },
  };
}
