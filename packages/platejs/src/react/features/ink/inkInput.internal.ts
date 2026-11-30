import { simulatedPressure } from '../../../internal/penStroke.internal';

/**
 * The layer's `touch-action`: a finger still pans the page natively while the
 * Draw tool is on unless `fingerDraws` is enabled.
 */
export const INK_TOUCH_ACTION = 'pan-x pan-y';
export const INK_FINGER_TOUCH_ACTION = 'none';

export const isStylusEraser = (event: PointerEvent) =>
  event.pointerType === 'pen' &&
  (event.button === 5 || (event.buttons & 32) !== 0);

export const isStylusTouch = (touch: Touch) =>
  (touch as Touch & { touchType?: string }).touchType === 'stylus';

export const inkDraws = (
  event: PointerEvent,
  drawing: boolean,
  fingerDraws = false
) =>
  !drawing &&
  (fingerDraws || event.pointerType !== 'touch') &&
  event.button === 0 &&
  !isStylusEraser(event);

export const inkSamplesOf = (event: PointerEvent): readonly PointerEvent[] => {
  const coalesced = event.getCoalescedEvents?.() ?? [];

  return coalesced.length > 0 ? coalesced : [event];
};

const PRESS_PRESSURE = 0.5;

export const inkPressure = (
  event: PointerEvent,
  previous: Readonly<{ distance: number; pressure: number }> | undefined,
  size: number
) => {
  if (event.pointerType === 'pen') {
    return Math.min(1, Math.max(0, event.pressure));
  }

  return previous
    ? simulatedPressure(previous.pressure, previous.distance, size)
    : PRESS_PRESSURE;
};
