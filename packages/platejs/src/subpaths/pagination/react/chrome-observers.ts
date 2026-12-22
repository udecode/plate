import type React from 'react';
import type { RefObject } from 'react';

import type { Editor } from '../../../core';
import {
  type ChromeMarginInsets,
  MAX_LAYOUT_INTROSPECTION_ITERS,
} from '../../../pagination';
import { resolveZoom } from './dom-helpers';
import { createSharedPaginationResizeHandle } from './resize-pool';
import { NOOP } from './types';

export function attachChromeBandObservers({
  breaksEl,
  editableRef,
  editor,
  epochRef,
  lastInsetsRef,
  mountedHost,
  setChromeInsets,
}: {
  breaksEl: HTMLDivElement;
  editableRef: RefObject<HTMLElement | null> | undefined;
  editor: Editor | null;
  epochRef: RefObject<{ changes: number }>;
  lastInsetsRef: RefObject<ChromeMarginInsets>;
  mountedHost: HTMLElement | null;
  setChromeInsets: React.Dispatch<React.SetStateAction<ChromeMarginInsets>>;
}): () => void {
  if (breaksEl.ownerDocument.defaultView?.matchMedia?.('print')?.matches) {
    return NOOP;
  }

  let disposed = false;
  let rafId: number | null = null;
  let measuring = false;
  const mutationObserverRef: { current: MutationObserver | null } = {
    current: null,
  };

  const resetEpoch = () => {
    epochRef.current.changes = 0;
  };

  const measureNow = () => {
    if (disposed || measuring) return;
    if (breaksEl.ownerDocument.defaultView?.matchMedia?.('print')?.matches) {
      return;
    }
    if (epochRef.current.changes >= MAX_LAYOUT_INTROSPECTION_ITERS) return;

    const headerEls = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-header]'
    );
    const footerEls = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-footer]'
    );

    if (headerEls.length === 0 && footerEls.length === 0) return;

    const host = editableRef?.current ?? mountedHost;
    const zoom = host ? resolveZoom(host) : 1;
    const saved: Array<readonly [HTMLElement, string, string]> = [];

    measuring = true;
    for (const el of headerEls) {
      saved.push([el, el.style.height, el.style.overflow]);
      el.style.height = 'auto';
      el.style.overflow = 'visible';
    }
    for (const el of footerEls) {
      saved.push([el, el.style.height, el.style.overflow]);
      el.style.height = 'auto';
      el.style.overflow = 'visible';
    }

    let nextHeader = 0;
    let nextFooter = 0;

    try {
      for (const el of headerEls) {
        const rectH = el.getBoundingClientRect().height / zoom;
        const intrinsic = Math.max(rectH, el.scrollHeight);
        if (Number.isFinite(intrinsic) && intrinsic > nextHeader) {
          nextHeader = Math.ceil(intrinsic);
        }
      }
      for (const el of footerEls) {
        const rectH = el.getBoundingClientRect().height / zoom;
        const intrinsic = Math.max(rectH, el.scrollHeight);
        if (Number.isFinite(intrinsic) && intrinsic > nextFooter) {
          nextFooter = Math.ceil(intrinsic);
        }
      }
    } finally {
      for (const [el, prevHeight, prevOverflow] of saved) {
        el.style.height = prevHeight;
        el.style.overflow = prevOverflow;
      }
      mutationObserverRef.current?.takeRecords();
      measuring = false;
    }

    const prev = lastInsetsRef.current;
    if (
      Math.abs((prev.headerHeight ?? 0) - nextHeader) < 1 &&
      Math.abs((prev.footerHeight ?? 0) - nextFooter) < 1
    ) {
      return;
    }

    const nextInsets: ChromeMarginInsets = {
      footerHeight: nextFooter,
      headerHeight: nextHeader,
    };
    lastInsetsRef.current = nextInsets;
    epochRef.current.changes += 1;
    setChromeInsets(nextInsets);
  };

  const scheduleMeasure = () => {
    if (disposed || measuring || rafId !== null) return;
    const win = breaksEl.ownerDocument.defaultView;
    if (win?.matchMedia?.('print')?.matches) return;
    if (win?.requestAnimationFrame) {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        measureNow();
      });
    } else {
      measureNow();
    }
  };

  const resetEpochAndMeasure = () => {
    epochRef.current.changes = 0;
    scheduleMeasure();
  };

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? createSharedPaginationResizeHandle(() => {
          if (!measuring) scheduleMeasure();
        })
      : null;
  const observedBandChildren = new Set<Element>();
  const syncBandObservers = () => {
    if (!resizeObserver) return;
    const nextTargets = new Set<Element>();
    for (const band of breaksEl.querySelectorAll(
      '[data-editor-page-header], [data-editor-page-footer]'
    )) {
      const child = band.firstElementChild;
      if (child) {
        nextTargets.add(child);
        if (!observedBandChildren.has(child)) {
          resizeObserver.track(child);
          observedBandChildren.add(child);
        }
      }
    }
    for (const prev of Array.from(observedBandChildren)) {
      if (!nextTargets.has(prev)) {
        resizeObserver.untrack(prev);
        observedBandChildren.delete(prev);
      }
    }
  };

  const mutationObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          if (measuring) return;
          syncBandObservers();
          scheduleMeasure();
        })
      : null;

  mutationObserverRef.current = mutationObserver;
  mutationObserver?.observe(breaksEl, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  const unsubscribeCommit = editor
    ? editor.subscribe((commit) => {
        if (!commit.docChanged) return;
        resetEpochAndMeasure();
      })
    : NOOP;

  const doc = breaksEl.ownerDocument;
  const win = doc.defaultView;
  breaksEl.addEventListener('input', resetEpoch, true);
  breaksEl.addEventListener('keydown', resetEpoch, true);
  breaksEl.addEventListener('pointerdown', resetEpoch, true);
  win?.addEventListener('resize', resetEpochAndMeasure);

  const fontSet = doc.fonts;
  const onFontsDone = () => {
    resetEpochAndMeasure();
  };
  fontSet?.addEventListener?.('loadingdone', onFontsDone);

  syncBandObservers();
  measureNow();

  return () => {
    disposed = true;
    if (rafId !== null) {
      win?.cancelAnimationFrame?.(rafId);
      rafId = null;
    }
    unsubscribeCommit();
    mutationObserver?.disconnect();
    mutationObserverRef.current = null;
    resizeObserver?.disconnect();
    observedBandChildren.clear();
    breaksEl.removeEventListener('input', resetEpoch, true);
    breaksEl.removeEventListener('keydown', resetEpoch, true);
    breaksEl.removeEventListener('pointerdown', resetEpoch, true);
    win?.removeEventListener('resize', resetEpochAndMeasure);
    fontSet?.removeEventListener?.('loadingdone', onFontsDone);
  };
}
