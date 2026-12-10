import { simulatedPressure } from '../../../internal/penStroke.internal';
import type { Editor } from '../../core';

/**
 * The layer's `touch-action`: a finger still pans the page natively while the
 * Draw tool is on unless `fingerDraws` is enabled.
 */
export const INK_TOUCH_ACTION = 'pan-x pan-y';
export const INK_FINGER_TOUCH_ACTION = 'none';

export const isStylusEraser = (event: PointerEvent) =>
  event.pointerType === 'pen' &&
  (event.button === 5 || (event.buttons & 32) !== 0);

export const isStylusBarrelButton = (event: PointerEvent) =>
  event.pointerType === 'pen' &&
  (event.button === 2 || (event.buttons & 2) !== 0);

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
    const base = Math.min(1, Math.max(0, event.pressure));
    const tiltDeg = Math.hypot(event.tiltX || 0, event.tiltY || 0);
    const tiltBoost =
      tiltDeg > 25 ? Math.min(0.25, ((tiltDeg - 25) / 65) * 0.25) : 0;

    return Math.min(1, base + tiltBoost);
  }

  return previous
    ? simulatedPressure(previous.pressure, previous.distance, size)
    : PRESS_PRESSURE;
};

const isDisabledControl = (element: HTMLElement) =>
  ('disabled' in element && Boolean((element as HTMLButtonElement).disabled)) ||
  element.getAttribute('aria-disabled') === 'true';

const passthroughControlAt = (
  event: PointerEvent,
  layer: HTMLElement
): HTMLElement | null => {
  const stack =
    layer.ownerDocument.elementsFromPoint?.(event.clientX, event.clientY) ?? [];
  const topBehind = stack.find((el) => !layer.contains(el));
  const control =
    topBehind?.closest<HTMLElement>('[data-ink-passthrough]') ?? null;

  if (!control || layer.contains(control) || isDisabledControl(control)) {
    return null;
  }

  return control;
};

/**
 * Route a primary pointerdown on `[data-ink-layer]` through to an underlying
 * `[data-ink-passthrough]` review control. Dispatches a bubbling `pointerdown`
 * first so Radix/Base-UI triggers (such as `DropdownMenuTrigger`) open natively,
 * and falls back to `.click()` only when `pointerdown` was not already handled.
 */
export const dispatchInkPassthrough = (
  event: PointerEvent,
  layer: HTMLElement
): boolean => {
  const control = passthroughControlAt(event, layer);

  if (!control) return false;

  // native-override: prevent overlay focus or selection while forwarding primary press to passthrough control
  event.preventDefault();

  const PointerEventCtor =
    layer.ownerDocument.defaultView?.PointerEvent ?? globalThis.PointerEvent;
  let pointerDownHandled = false;

  if (typeof PointerEventCtor === 'function') {
    const forwarded = new PointerEventCtor('pointerdown', {
      bubbles: true,
      button: event.button,
      buttons: event.buttons,
      cancelable: true,
      clientX: event.clientX,
      clientY: event.clientY,
      ctrlKey: event.ctrlKey,
      isPrimary: event.isPrimary,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
    });

    pointerDownHandled = !control.dispatchEvent(forwarded);
  }
  if (!pointerDownHandled) {
    control.click();
  }

  return true;
};

const activeInkViews = new WeakMap<Document, Editor>();
const pendingExitFocus = new WeakSet<Editor>();

export const markActiveInkView = (doc: Document, view: Editor) => {
  activeInkViews.set(doc, view);
};

export const clearActiveInkView = (doc: Document, view: Editor) => {
  if (activeInkViews.get(doc) === view) {
    activeInkViews.delete(doc);
  }
};

export const isActiveInkView = (doc: Document, view: Editor) =>
  activeInkViews.get(doc) === view;

export const requestInkExitFocus = (view: Editor) => {
  pendingExitFocus.add(view);
};

export const consumeInkExitFocus = (view: Editor) =>
  pendingExitFocus.delete(view);

/**
 * Focus the non-editable ink layer after a mouse gesture so keyboard undo,
 * Escape, and lasso delete stay scoped to this view without focusing the
 * editable or triggering mobile virtual keyboards.
 */
export const focusInkView = (_view: Editor, layer: HTMLElement) => {
  if (!layer.contains(layer.ownerDocument.activeElement)) {
    layer.focus({ preventScroll: true });
  }
};

const INK_FREEZE_STYLES =
  '[data-ink-frozen="true"],[data-ink-frozen="true"] *{user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important;}@media print{[data-ink-layer][data-ink-print="hide"]{display:none!important;}}';

type SharedInkFreezeStyleEntry = {
  count: number;
  element: HTMLStyleElement;
};

const SHARED_INK_FREEZE_STYLES = new WeakMap<
  Document,
  SharedInkFreezeStyleEntry
>();

export const retainSharedInkFreezeStyles = (doc: Document): (() => void) => {
  let entry = SHARED_INK_FREEZE_STYLES.get(doc);

  if (!entry) {
    const element = doc.createElement('style');

    element.setAttribute('data-ink-freeze-styles', '');
    element.textContent = INK_FREEZE_STYLES;
    (doc.head ?? doc.documentElement)?.append(element);
    entry = { count: 0, element };
    SHARED_INK_FREEZE_STYLES.set(doc, entry);
  }
  entry.count += 1;

  return () => {
    const active = SHARED_INK_FREEZE_STYLES.get(doc);

    if (!active) return;
    active.count -= 1;
    if (active.count <= 0) {
      active.element.remove();
      SHARED_INK_FREEZE_STYLES.delete(doc);
    }
  };
};
