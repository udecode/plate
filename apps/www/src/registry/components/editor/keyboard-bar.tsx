'use client';

import * as React from 'react';

export const VISUAL_VIEWPORT_PADDING_PX = 16;
export const TOUCH_SWIPE_SLOP_PX = 8;

export const KeyboardToolbarContext = React.createContext(false);
export const KeyboardToolbarMenuSideContext = React.createContext<
  'bottom' | 'top'
>('top');
export const useIsKeyboardToolbar = () =>
  React.useContext(KeyboardToolbarContext);
export const useKeyboardToolbarMenuSide = () =>
  React.useContext(KeyboardToolbarMenuSideContext);

/** Listens for events on some targets, and returns what stops it. */
export function listen<E extends Event>(
  targets: ReadonlyArray<EventTarget | null | undefined>,
  types: string,
  onEvent: (event: E) => void,
  options?: Omit<AddEventListenerOptions, 'signal'>
) {
  const life = new AbortController();
  for (const target of targets) {
    for (const type of types.split(' ')) {
      const listener = onEvent as EventListener;
      target?.addEventListener(type, listener, {
        ...options,
        signal: life.signal,
      });
    }
  }

  return () => life.abort();
}

/** Runs only the last callback that it got. */
export function createTimer() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);

  return {
    start: (run: () => void, delay: number) => {
      stop();
      timer = setTimeout(run, delay);
    },
    stop,
  };
}

const viewOf = (doc?: Document | null) =>
  doc?.defaultView ?? (typeof window === 'undefined' ? null : window);

/** The tallest viewport since the last rotation, which is the one without a keyboard. */
type ViewportRecord = {
  height: number;
  measure: () => void;
  watchers: number;
  width: number;
};
const viewportRecords = new WeakMap<Window, ViewportRecord>();

const unzoomedHeight = ({ height, scale }: VisualViewport) => height * scale;

function recordOf(view: Window): ViewportRecord {
  const known = viewportRecords.get(view);
  if (known) return known;

  const record: ViewportRecord = {
    height: 0,
    measure: () => {
      const viewport = view.visualViewport;
      if (!viewport) return;

      const width =
        viewport.width > 0 ? viewport.width * viewport.scale : view.innerWidth;
      // A 6:5 foldable's rotation moves the width by 20%.
      if (Math.abs(width - record.width) > record.width * 0.1) {
        record.width = width;
        record.height = 0;
      }
      record.height = Math.max(record.height, unzoomedHeight(viewport));
    },
    watchers: 0,
    width: 0,
  };
  viewportRecords.set(view, record);

  return record;
}

/** Remembers the viewport without a keyboard, so `softKeyboardUp` can tell the two apart. */
export function watchViewport(doc?: Document) {
  const view = viewOf(doc);
  if (!view) return undefined;

  const record = recordOf(view);
  record.watchers += 1;
  if (record.watchers === 1) {
    record.measure();
    view.visualViewport?.addEventListener('resize', record.measure);
  }

  return () => {
    record.watchers -= 1;
    if (record.watchers > 0) return;

    view.visualViewport?.removeEventListener('resize', record.measure);
    record.height = 0;
    record.width = 0;
  };
}

type VirtualKeyboardLike = EventTarget & {
  boundingRect?: DOMRectReadOnly;
  overlaysContent?: boolean;
};

/** Returns `navigator.virtualKeyboard` when the browser exposes it. */
export function virtualKeyboardOf(
  view?: Window | null
): VirtualKeyboardLike | null {
  if (!view) return null;
  const nav: Navigator & { virtualKeyboard?: VirtualKeyboardLike } =
    view.navigator;

  return nav.virtualKeyboard ?? null;
}

/** Keyboard height that overlaps the visual viewport (opt-in VirtualKeyboard API). */
export function virtualKeyboardHeight(view?: Window | null): number {
  if (!view) return 0;
  const vk = virtualKeyboardOf(view);
  const height = vk?.boundingRect?.height ?? 0;
  if (height <= 0) return 0;
  const overlaps =
    vk?.overlaysContent ||
    !view.visualViewport ||
    view.visualViewport.height >= view.innerHeight - 1;

  return overlaps ? height : 0;
}

/** While nothing calls `watchViewport`, this misses a keyboard that shrinks the layout viewport too. */
export function softKeyboardUp(doc?: Document) {
  const view = viewOf(doc);
  if (!view) return false;

  if ((virtualKeyboardOf(view)?.boundingRect?.height ?? 0) > 0) return true;

  const viewport = view.visualViewport;
  if (!viewport) return false;

  const record = recordOf(view);
  record.measure();

  // 150 px is more than a URL bar hides and less than any keyboard covers.
  return (
    Math.max(record.height, view.innerHeight) - unzoomedHeight(viewport) > 150
  );
}

/** The height of a bar that the app pins to the bottom of a phone screen. */
export function readEditorMobileInsetBottom(
  doc: Document | null | undefined
): number {
  const view = doc?.defaultView;
  if (!view) return 0;

  const inset = Number.parseFloat(
    view
      .getComputedStyle(doc.documentElement)
      .getPropertyValue('--editor-mobile-inset-bottom')
  );

  return Math.max(0, inset || 0);
}

/** Limits a popup's height to what the soft keyboard and a pinned bottom bar leave of the screen. */
export function resolveKeyboardAwareAvailableHeight(
  doc: Document | null | undefined,
  availableHeight: number,
  { minHeight = 0, minVisualHeight = 120, paddingMultiplier = 1 } = {}
): number {
  const view = doc?.defaultView;
  const inset = readEditorMobileInsetBottom(doc);
  const rawScreen = view?.visualViewport?.height ?? view?.innerHeight ?? 0;
  const screen = Math.max(0, rawScreen - virtualKeyboardHeight(view));
  if (!screen || (inset <= 0 && !softKeyboardUp(doc ?? undefined))) {
    return Math.max(minHeight, availableHeight);
  }

  const padding = VISUAL_VIEWPORT_PADDING_PX * paddingMultiplier;
  const visible = Math.max(
    minVisualHeight,
    Math.floor(Math.max(0, screen - inset) - padding)
  );

  return Math.max(
    minHeight,
    availableHeight > 0 ? Math.min(availableHeight, visible) : visible
  );
}

/** Scrolls what holds an element, from the inside out, until it moved by `distance`. */
export function scrollAncestorsBy(element: Element | null, distance: number) {
  const view = viewOf(element?.ownerDocument);
  if (!view) return;
  let rest = distance;

  for (
    let box = element?.parentElement;
    box && Math.abs(rest) > 1;
    box = box.parentElement
  ) {
    if (
      box.scrollHeight <= box.clientHeight ||
      !/auto|scroll|overlay/.test(view.getComputedStyle(box).overflowY)
    ) {
      continue;
    }
    const before = box.scrollTop;
    box.scrollTop += rest;
    rest -= box.scrollTop - before;
  }
  if (Math.abs(rest) > 1) view.scrollBy({ behavior: 'instant', top: rest });
}

const COARSE_POINTER_QUERY = '(pointer: coarse)';

export function useCoarsePointer(doc?: Document) {
  const view = viewOf(doc);

  return React.useSyncExternalStore(
    React.useCallback(
      (onChange) => {
        const media = view?.matchMedia?.(COARSE_POINTER_QUERY);
        media?.addEventListener('change', onChange);

        return () => media?.removeEventListener('change', onChange);
      },
      [view]
    ),
    () => view?.matchMedia?.(COARSE_POINTER_QUERY).matches ?? false,
    () => false
  );
}

const isInside = (
  owner: Element | null | undefined,
  target: EventTarget | null
) =>
  !!owner &&
  target instanceof (owner.ownerDocument.defaultView ?? window).Node &&
  owner.contains(target);

export function isToolbarSwipe(toolbar: HTMLElement | null, event?: Event) {
  return (
    (event?.type === 'touchmove' || event?.type === 'touchend') &&
    isInside(toolbar, event.target)
  );
}

export function isToolbarTouchPointerDown(
  toolbar: HTMLElement | null,
  event?: Event
) {
  return (
    event?.type === 'pointerdown' &&
    (event as PointerEvent).pointerType === 'touch' &&
    isInside(toolbar, event.target)
  );
}

/** The box inside of a toolbar that a sideways swipe on the target scrolls. */
function scrollerAt(toolbar: HTMLElement, target: Node): Element {
  let element = target.nodeType === 1 ? (target as Element) : null;
  element ??= target.parentElement;

  while (element && element !== toolbar) {
    if (element.scrollWidth > element.clientWidth + 1) return element;
    element = element.assignedSlot ?? element.parentElement;
  }

  return toolbar;
}

/**
 * Defers dismissal for a touch press inside a toolbar until the gesture
 * resolves: a clean tap dismisses via `onTapDismiss`, while a horizontal swipe
 * stays open so `useToolbarScrollDismiss` owns closing once the trigger hides.
 */
export function useToolbarTouchDismiss(
  open: boolean,
  toolbar: HTMLElement | null,
  hostRef: React.RefObject<Element | null>,
  onTapDismiss: (event: Event) => void
) {
  const stopRef = React.useRef<(() => void) | null>(null);
  const onTapDismissRef = React.useRef(onTapDismiss);

  React.useInsertionEffect(() => {
    onTapDismissRef.current = onTapDismiss;
  });
  React.useEffect(() => () => stopRef.current?.(), [open]);

  return React.useCallback(
    (event: Event) => {
      if (!open || !toolbar || !isToolbarTouchPointerDown(toolbar, event)) {
        return false;
      }

      stopRef.current?.();
      // The overlay's own trigger handles its tap, which toggles the overlay.
      if (isInside(hostRef.current, event.target)) return true;

      const { clientX = 0, clientY = 0 } = event as PointerEvent;
      const scroller = scrollerAt(toolbar, event.target as Node);
      const readScroll = () => `${scroller.scrollLeft} ${toolbar.scrollLeft}`;
      const scrollAtStart = readScroll();
      let moved = false;
      const onGesture = (next: Event) => {
        if (readScroll() !== scrollAtStart) moved = true;
        if (next.type === 'scroll') return;
        if (next.type === 'touchmove') {
          const { changedTouches, touches } = next as TouchEvent;
          const touch = touches[0] ?? changedTouches[0];
          const distance = touch
            ? Math.hypot(touch.clientX - clientX, touch.clientY - clientY)
            : 0;
          if (distance > TOUCH_SWIPE_SLOP_PX) moved = true;
          return;
        }
        stopRef.current?.();
        if (next.type === 'touchend' && !moved) onTapDismissRef.current(next);
      };
      const on = { capture: true, passive: true };
      const types = 'touchmove touchend touchcancel';
      const stops = [
        listen([toolbar.ownerDocument], types, onGesture, on),
        listen([toolbar], 'scroll', onGesture, on),
      ];
      stopRef.current = () => stops.forEach((stop) => stop());

      return true;
    },
    [hostRef, open, toolbar]
  );
}

const isNonZeroRect = (rect: DOMRect | undefined | null): rect is DOMRect =>
  Boolean(
    rect &&
    (rect.height > 0 || rect.width > 0 || rect.top !== 0 || rect.bottom !== 0)
  );

/** Resolves the active caret/selection end rect, falling back to the containing block on empty lines. */
export function readSelectionEndRect(
  domRange: Range | null,
  targetEditable: HTMLElement | null
): DOMRect | null {
  if (!domRange || !targetEditable?.contains(domRange.endContainer)) {
    return null;
  }

  const rects = [...domRange.getClientRects()].filter(isNonZeroRect);
  if (rects.length > 0) {
    return domRange.collapsed ? rects[0] : (rects.at(-1) ?? rects[0]);
  }

  const rangeRect = domRange.getBoundingClientRect();
  if (isNonZeroRect(rangeRect)) return rangeRect;

  const container =
    domRange.endContainer.nodeType === 1
      ? (domRange.endContainer as Element)
      : domRange.endContainer.parentElement;
  const block =
    container?.closest?.('[data-editor-node="element"]') ?? container;
  if (!block || !targetEditable.contains(block)) return null;

  const blockRect = block.getBoundingClientRect();
  return isNonZeroRect(blockRect) ? blockRect : null;
}

const TOUCH_PAN_LOCK_PX = 4;

/** Drives horizontal touch scrolling inside mobile toolbars so the first swipe never chains into page scroll. */
export function useHorizontalTouchSwipeScroll(
  scrollElement: HTMLElement | null
) {
  React.useEffect(() => {
    if (!scrollElement) return undefined;

    let touchId: number | null = null;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let swiped = false;
    let suppressClickUntil = 0;

    const findTouch = (list: TouchList): Touch | null => {
      if (touchId === null) return null;
      for (const touch of Array.from(list)) {
        if (touch.identifier === touchId) return touch;
      }
      return null;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        touchId = null;
        return;
      }
      const touch = event.touches[0];
      touchId = touch.identifier;
      startX = touch.clientX;
      startY = touch.clientY;
      startScrollLeft = scrollElement.scrollLeft;
      swiped = false;
    };

    const onTouchMove = (event: TouchEvent) => {
      const touch = findTouch(event.touches);
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (!swiped && Math.hypot(dx, dy) <= TOUCH_PAN_LOCK_PX) return;
      swiped = true;
      if (event.cancelable) event.preventDefault();
      if (scrollElement.scrollWidth > scrollElement.clientWidth + 1) {
        const maxLeft = scrollElement.scrollWidth - scrollElement.clientWidth;
        scrollElement.scrollLeft = Math.max(
          0,
          Math.min(maxLeft, startScrollLeft - dx)
        );
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (!findTouch(event.changedTouches)) return;
      if (swiped) suppressClickUntil = Date.now() + 250;
      touchId = null;
      swiped = false;
    };

    const onClickCapture = (event: MouseEvent) => {
      if (Date.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickUntil = 0;
      }
    };

    scrollElement.addEventListener('touchstart', onTouchStart, {
      passive: true,
    });
    scrollElement.addEventListener('touchmove', onTouchMove, {
      passive: false,
    });
    scrollElement.addEventListener('touchend', onTouchEnd, { passive: true });
    scrollElement.addEventListener('touchcancel', onTouchEnd, {
      passive: true,
    });
    scrollElement.addEventListener('click', onClickCapture, { capture: true });

    return () => {
      scrollElement.removeEventListener('touchstart', onTouchStart);
      scrollElement.removeEventListener('touchmove', onTouchMove);
      scrollElement.removeEventListener('touchend', onTouchEnd);
      scrollElement.removeEventListener('touchcancel', onTouchEnd);
      scrollElement.removeEventListener('click', onClickCapture, {
        capture: true,
      });
    };
  }, [scrollElement]);
}
