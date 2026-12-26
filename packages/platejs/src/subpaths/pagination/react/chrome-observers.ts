import type React from 'react';
import type { RefObject } from 'react';

import type { Editor } from '../../../core';
import {
  type ChromeMarginInsets,
  MAX_LAYOUT_INTROSPECTION_ITERS,
} from '../../../pagination';
import { createSharedPaginationResizeHandle, resolveZoom } from './dom-helpers';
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
  const doc = breaksEl.ownerDocument;
  const win = doc.defaultView;
  if (win?.matchMedia?.('print')?.matches) return NOOP;

  let disposed = false;
  let rafId: number | null = null;
  let measuring = false;
  let mutObs: MutationObserver | null = null;

  const measureNow = () => {
    if (disposed || measuring || win?.matchMedia?.('print')?.matches) return;
    if (epochRef.current.changes >= MAX_LAYOUT_INTROSPECTION_ITERS) return;
    const headers = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-header]'
    );
    const footers = breaksEl.querySelectorAll<HTMLElement>(
      '[data-editor-page-footer]'
    );
    if (headers.length === 0 && footers.length === 0) return;

    const host = editableRef?.current ?? mountedHost;
    const zoom = host ? resolveZoom(host) : 1;
    const saved: Array<readonly [HTMLElement, string, string]> = [];
    measuring = true;
    for (const el of [...headers, ...footers]) {
      saved.push([el, el.style.height, el.style.overflow]);
      el.style.height = 'auto';
      el.style.overflow = 'visible';
    }
    const maxIntrinsic = (list: NodeListOf<HTMLElement>) => {
      let max = 0;
      for (const el of list) {
        const h = Math.max(
          el.getBoundingClientRect().height / zoom,
          el.scrollHeight
        );
        if (Number.isFinite(h) && h > max) max = Math.ceil(h);
      }
      return max;
    };
    let nextHeader = 0;
    let nextFooter = 0;
    try {
      nextHeader = maxIntrinsic(headers);
      nextFooter = maxIntrinsic(footers);
    } finally {
      for (const [el, h, o] of saved) {
        el.style.height = h;
        el.style.overflow = o;
      }
      mutObs?.takeRecords();
      measuring = false;
    }

    const prev = lastInsetsRef.current;
    if (
      Math.abs((prev.headerHeight ?? 0) - nextHeader) < 1 &&
      Math.abs((prev.footerHeight ?? 0) - nextFooter) < 1
    ) {
      return;
    }
    const next: ChromeMarginInsets = {
      footerHeight: nextFooter,
      headerHeight: nextHeader,
    };
    lastInsetsRef.current = next;
    epochRef.current.changes += 1;
    setChromeInsets(next);
  };

  const scheduleMeasure = () => {
    if (
      disposed ||
      measuring ||
      rafId !== null ||
      win?.matchMedia?.('print')?.matches
    ) {
      return;
    }
    if (win?.requestAnimationFrame) {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        measureNow();
      });
    } else measureNow();
  };
  const resetEpoch = () => {
    epochRef.current.changes = 0;
  };
  const resetAndMeasure = () => {
    resetEpoch();
    scheduleMeasure();
  };

  const resizeObs =
    typeof ResizeObserver !== 'undefined'
      ? createSharedPaginationResizeHandle(() => {
          if (!measuring) scheduleMeasure();
        })
      : null;
  const observed = new Set<Element>();
  const syncBands = () => {
    if (!resizeObs) return;
    const next = new Set<Element>();
    for (const band of breaksEl.querySelectorAll(
      '[data-editor-page-header], [data-editor-page-footer]'
    )) {
      const c = band.firstElementChild;
      if (c) {
        next.add(c);
        if (!observed.has(c)) {
          resizeObs.track(c);
          observed.add(c);
        }
      }
    }
    for (const p of Array.from(observed)) {
      if (!next.has(p)) {
        resizeObs.untrack(p);
        observed.delete(p);
      }
    }
  };

  mutObs =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
          if (!measuring) {
            syncBands();
            scheduleMeasure();
          }
        })
      : null;
  mutObs?.observe(breaksEl, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  const unsub = editor
    ? editor.subscribe((c) => {
        if (c.docChanged) resetAndMeasure();
      })
    : NOOP;
  for (const ev of ['input', 'keydown', 'pointerdown'] as const) {
    breaksEl.addEventListener(ev, resetEpoch, true);
  }
  win?.addEventListener('resize', resetAndMeasure);
  doc.fonts?.addEventListener?.('loadingdone', resetAndMeasure);
  syncBands();
  measureNow();

  return () => {
    disposed = true;
    if (rafId !== null) win?.cancelAnimationFrame?.(rafId);
    unsub();
    mutObs?.disconnect();
    resizeObs?.disconnect();
    observed.clear();
    for (const ev of ['input', 'keydown', 'pointerdown'] as const) {
      breaksEl.removeEventListener(ev, resetEpoch, true);
    }
    win?.removeEventListener('resize', resetAndMeasure);
    doc.fonts?.removeEventListener?.('loadingdone', resetAndMeasure);
  };
}
