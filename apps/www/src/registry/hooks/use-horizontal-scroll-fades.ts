'use client';

import * as React from 'react';

import { observeResize } from '@/registry/lib/resize-observer';

const EMPTY_SCROLL_FADE_MASK = 0;

function readHorizontalScrollFadeMask(element: HTMLElement | null) {
  if (!element) return EMPTY_SCROLL_FADE_MASK;
  const left = element.scrollLeft > 1 ? 1 : 0;
  const right =
    element.scrollWidth - element.clientWidth - element.scrollLeft > 1 ? 2 : 0;

  return left | right;
}

export function useHorizontalScrollFades(element: HTMLElement | null) {
  const mask = React.useSyncExternalStore(
    React.useCallback(
      (onStoreChange) => {
        if (!element) return () => {};

        element.addEventListener('scroll', onStoreChange, { passive: true });
        const stopResize = observeResize(element, onStoreChange);

        return () => {
          element.removeEventListener('scroll', onStoreChange);
          stopResize();
        };
      },
      [element]
    ),
    () => readHorizontalScrollFadeMask(element),
    () => EMPTY_SCROLL_FADE_MASK
  );

  return { left: (mask & 1) !== 0, right: (mask & 2) !== 0 };
}
