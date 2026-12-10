import type { InkTool } from '../../../features/ink/lib';
import { type Editor, HistoryPlugin } from '../../core';
import { isStylusBarrelButton, isStylusTouch } from './inkInput.internal';
import { InkPlugin } from './InkPlugin';

const MULTI_TAP_MAX_MS = 350;
const MULTI_TAP_MAX_MOVE_PX = 16;
const BARREL_DOUBLE_TAP_MS = 350;

type TouchOrigin = Readonly<{ x: number; y: number }>;

const nonStylusTouchesOf = (list: TouchList): Touch[] =>
  Array.from(list).filter((touch) => !isStylusTouch(touch));

/**
 * Multi-touch tablet gestures (2-finger tap undo, 3-finger tap redo, and
 * pinch-zoom passthrough cancel) plus stylus barrel double-tap tool toggle.
 */
export const attachInkTouchGestures = ({
  editor,
  layer,
  onGesture,
  onMultiTouchCancel,
  readOnly,
  tool,
  view,
}: Readonly<{
  editor: Editor;
  layer: HTMLElement;
  onGesture?: (kind: 'redo' | 'toggle-tool' | 'undo') => void;
  onMultiTouchCancel: () => void;
  readOnly: () => boolean;
  tool: () => InkTool | null;
  view: Editor;
}>) => {
  let activeTap: {
    cancelled: boolean;
    maxFingers: number;
    origins: Map<number, TouchOrigin>;
    startedAt: number;
  } | null = null;
  let lastBarrelTapAt = Number.NEGATIVE_INFINITY;

  const onTouchStart = (event: TouchEvent) => {
    if (!tool()) {
      activeTap = null;

      return;
    }

    const fingerTouches = nonStylusTouchesOf(event.touches);

    if (fingerTouches.length >= 2) {
      onMultiTouchCancel();
    }
    if (readOnly() || fingerTouches.length === 0) return;

    const now = performance.now();

    if (!activeTap) {
      activeTap = {
        cancelled: false,
        maxFingers: fingerTouches.length,
        origins: new Map(
          fingerTouches.map((touch) => [
            touch.identifier,
            { x: touch.clientX, y: touch.clientY },
          ])
        ),
        startedAt: now,
      };

      return;
    }

    if (now - activeTap.startedAt > MULTI_TAP_MAX_MS) {
      activeTap.cancelled = true;

      return;
    }

    for (const touch of fingerTouches) {
      if (!activeTap.origins.has(touch.identifier)) {
        activeTap.origins.set(touch.identifier, {
          x: touch.clientX,
          y: touch.clientY,
        });
      }
    }
    activeTap.maxFingers = Math.max(activeTap.maxFingers, fingerTouches.length);
    if (activeTap.maxFingers > 3) {
      activeTap.cancelled = true;
    }
  };

  const onTouchMove = (event: TouchEvent) => {
    if (!activeTap || activeTap.cancelled) return;

    for (const touch of nonStylusTouchesOf(event.changedTouches)) {
      const origin = activeTap.origins.get(touch.identifier);

      if (
        origin &&
        Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) >
          MULTI_TAP_MAX_MOVE_PX
      ) {
        activeTap.cancelled = true;

        return;
      }
    }
  };

  const onTouchEnd = (event: TouchEvent) => {
    if (!activeTap) return;
    if (nonStylusTouchesOf(event.touches).length > 0) return;

    const tap = activeTap;

    activeTap = null;
    if (
      tap.cancelled ||
      !tool() ||
      readOnly() ||
      performance.now() - tap.startedAt > MULTI_TAP_MAX_MS
    ) {
      return;
    }
    if (tap.maxFingers !== 2 && tap.maxFingers !== 3) return;

    const history = editor.plugin(HistoryPlugin);

    if (!history.installed) return;

    if (tap.maxFingers === 2) {
      history.api.undo();
      onGesture?.('undo');
    } else {
      history.api.redo();
      onGesture?.('redo');
    }
  };

  const onTouchCancel = () => {
    activeTap = null;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!tool() || readOnly() || !isStylusBarrelButton(event)) return;

    const now = performance.now();

    if (now - lastBarrelTapAt <= BARREL_DOUBLE_TAP_MS) {
      lastBarrelTapAt = Number.NEGATIVE_INFINITY;
      if (view.plugin(InkPlugin).api.toggleLastTool()) {
        onGesture?.('toggle-tool');
      }

      return;
    }

    lastBarrelTapAt = now;
  };

  layer.addEventListener('touchstart', onTouchStart, { passive: true });
  layer.addEventListener('touchmove', onTouchMove, { passive: true });
  layer.addEventListener('touchend', onTouchEnd, { passive: true });
  layer.addEventListener('touchcancel', onTouchCancel, { passive: true });
  layer.addEventListener('pointerdown', onPointerDown);

  return {
    detach: () => {
      activeTap = null;
      layer.removeEventListener('touchstart', onTouchStart);
      layer.removeEventListener('touchmove', onTouchMove);
      layer.removeEventListener('touchend', onTouchEnd);
      layer.removeEventListener('touchcancel', onTouchCancel);
      layer.removeEventListener('pointerdown', onPointerDown);
    },
  };
};
