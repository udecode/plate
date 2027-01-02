'use client';

import * as React from 'react';

import { observeResize } from '@/registry/lib/resize-observer';

const PIN_THRESHOLD_PX = 12;
const UNPIN_DELTA_PX = 2;

/**
 * Keeps a scrollable feed pinned to its latest item until the user scrolls up,
 * re-pinning when they scroll back within the bottom threshold.
 */
export function useBottomPin<
  TScroller extends HTMLElement = HTMLDivElement,
  TContent extends HTMLElement = HTMLOListElement,
>({
  pinTrigger,
  scrollKey,
  topOverflowThreshold = 2,
}: {
  /** Re-pins to the bottom whenever this counter increases (for example message count). */
  pinTrigger?: number;
  /** Re-scrolls while pinned whenever this value changes (for example streaming status). */
  scrollKey?: unknown;
  /** Minimum `scrollTop` (px) before `hasTopOverflow` becomes `true`. */
  topOverflowThreshold?: number;
} = {}) {
  const scrollerRef = React.useRef<TScroller>(null);
  const contentRef = React.useRef<TContent>(null);
  const pinnedRef = React.useRef(true);
  const pinRef = React.useRef<(force?: boolean) => void>(() => {});
  const prevTriggerRef = React.useRef(pinTrigger);
  const [hasTopOverflow, setHasTopOverflow] = React.useState(false);

  React.useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;

    if (!scroller || !content) return undefined;

    let disposed = false;
    let lastScrollTop = scroller.scrollTop;

    const syncTopOverflow = () => {
      setHasTopOverflow(scroller.scrollTop > topOverflowThreshold);
    };

    const pin = (force = false) => {
      if (disposed) return;
      if (force) pinnedRef.current = true;
      if (
        pinnedRef.current &&
        (force || !content.contains(document.activeElement))
      ) {
        scroller.scrollTop = scroller.scrollHeight;
        lastScrollTop = scroller.scrollTop;
      }
      syncTopOverflow();
    };

    const onScroll = () => {
      const distance =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

      if (distance < PIN_THRESHOLD_PX) {
        pinnedRef.current = true;
      } else if (scroller.scrollTop + UNPIN_DELTA_PX < lastScrollTop) {
        pinnedRef.current = false;
      }

      lastScrollTop = scroller.scrollTop;
      syncTopOverflow();
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    // Both boxes can move the bottom as lazy composers mount or fonts swap.
    const stopResize = observeResize([scroller, content], () => pin(false));
    pinRef.current = pin;
    pin(true);

    const rafId = window.requestAnimationFrame(() => pin(false));
    void document.fonts?.ready.then(() => pin(false));

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      stopResize();
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [topOverflowThreshold]);

  React.useLayoutEffect(() => {
    if (
      pinTrigger !== undefined &&
      prevTriggerRef.current !== undefined &&
      pinTrigger > prevTriggerRef.current
    ) {
      pinRef.current(true);
    } else {
      pinRef.current(false);
    }
    prevTriggerRef.current = pinTrigger;
  }, [pinTrigger, scrollKey]);

  const pinToBottom = React.useCallback(() => {
    pinRef.current(true);
  }, []);

  return { contentRef, hasTopOverflow, pinToBottom, scrollerRef };
}
