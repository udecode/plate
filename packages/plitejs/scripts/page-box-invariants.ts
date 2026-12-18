import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { GlobalRegistrator } from '@happy-dom/global-registrator';

import type { PageLayoutPage, PageLayoutSnapshot } from '../src/pagination';

GlobalRegistrator.register();

const React = await import('react');
const { act, render } = await import('@testing-library/react');
const { normalizePageMargins } =
  await import('../src/pagination/metrics.internal');
const { publishHostLayoutState } =
  await import('../src/pagination/react/layout-store');
const { usePageBox } = await import('../src/pagination/react/page-box-store');
const { findPageRangeInBounds } =
  await import('../src/pagination/react/viewport-plan');

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const buildSnapshot = (pageCount: number): PageLayoutSnapshot => {
  const pages: PageLayoutPage[] = [];
  const pageWidth = 816;
  const pageHeight = 1056;
  const pageGap = 24;

  for (let i = 0; i < pageCount; i += 1) {
    pages.push({
      contentRect: {
        height: pageHeight - 192,
        left: 72,
        top: 96,
        width: pageWidth - 144,
      },
      height: pageHeight,
      index: i,
      sectionIndex: 0,
      sectionPageIndex: i,
      top: i * (pageHeight + pageGap),
      width: pageWidth,
    });
  }

  return {
    converged: true,
    iterations: 1,
    pageCount,
    pageGap,
    pages,
    settled: true,
  };
};

// 1. Boundary Law: packages/platejs/src/pagination/ never scrapes Plite private pagination DOM attributes.
const pageOverlaySource = readFileSync(
  resolve(REPO_ROOT, 'packages/platejs/src/pagination/react/PageOverlay.tsx'),
  'utf-8'
);

for (const forbidden of [
  'data-editor-pagination-shell',
  'data-editor-page-surfaces',
  'data-editor-page-surface',
]) {
  assert.equal(
    pageOverlaySource.includes(forbidden),
    false,
    `PageOverlay.tsx must not scrape Plite private attribute "${forbidden}".`
  );
}

// 1b. Single authority for margin normalization and optional paginationPageField access in copied page-chrome/ruler/setup UI.
for (const relPath of [
  'apps/www/src/registry/components/editor/page-chrome.tsx',
  'apps/www/src/registry/components/editor/page-setup-dialog.tsx',
  'apps/www/src/registry/components/editor/page-ruler.tsx',
]) {
  const source = readFileSync(resolve(REPO_ROOT, relPath), 'utf-8');
  assert.equal(
    /\b(?:const|function)\s+(?:toMargins|normalizePageMargins)\b/.test(source),
    false,
    `${relPath} must use normalizePageMargins from platejs/pagination instead of defining a local margin normalizer.`
  );
}

const pageChromePluginSource = readFileSync(
  resolve(
    REPO_ROOT,
    'apps/www/src/registry/components/editor/page-chrome-plugin.ts'
  ),
  'utf-8'
);
const rawPageFieldReads =
  pageChromePluginSource.match(/\.getField\(\s*paginationPageField\s*\)/g) ??
  [];
assert.equal(
  rawPageFieldReads.length,
  1,
  `page-chrome-plugin.ts must route all paginationPageField reads through one safe reader helper (found ${rawPageFieldReads.length} raw .getField(paginationPageField) calls).`
);

const pageChromeSource = readFileSync(
  resolve(REPO_ROOT, 'apps/www/src/registry/components/editor/page-chrome.tsx'),
  'utf-8'
);
for (const forbiddenHook of [
  'useStateFieldValue(paginationPageField)',
  'usePluginStore(PaginationPlugin',
]) {
  assert.equal(
    pageChromeSource.includes(forbiddenHook),
    false,
    `page-chrome.tsx must guard optional PaginationPlugin reads instead of calling "${forbiddenHook}".`
  );
}

// 2. normalizePageMargins clamps negative/non-finite inputs cleanly.
assert.deepEqual(normalizePageMargins(-12), {
  bottom: 0,
  left: 0,
  right: 0,
  top: 0,
});
assert.deepEqual(
  normalizePageMargins({
    bottom: Number.NaN,
    left: Number.POSITIVE_INFINITY,
    right: 48,
    top: -5,
  }),
  { bottom: 0, left: 0, right: 48, top: 0 }
);

// 3. Un-thresholded O(log N) findPageRangeInBounds narrows 1,000 pages to <= 6 candidates.
const bigSnapshot = buildSnapshot(1000);
const rangeMid = findPageRangeInBounds(
  bigSnapshot.pages,
  500 * 1080,
  500 * 1080 + 800,
  2
);

assert.equal(rangeMid.startIndex <= 500 && rangeMid.endIndex >= 500, true);
assert.equal(
  rangeMid.endIndex - rangeMid.startIndex + 1 <= 8,
  true,
  `Expected <= 8 candidate pages, got ${rangeMid.endIndex - rangeMid.startIndex + 1}`
);

// 4. Shared HostPageBoxStore: 4 concurrent subscribers share 1 ResizeObserver, 1 MutationObserver,
//    1 scroll listener, <= 8 page reads per scroll tick across 1,000 pages, and 0 getComputedStyle calls on scroll.
let resizeObserverConstructs = 0;
let mutationObserverConstructs = 0;
let scrollListenerAdds = 0;
let computedStyleCalls = 0;
let pageQueryCalls = 0;

const OriginalResizeObserver = globalThis.ResizeObserver;
const OriginalMutationObserver = globalThis.MutationObserver;
const origAddEventListener = window.addEventListener.bind(window);
const origGetComputedStyle = window.getComputedStyle.bind(window);

class CountingResizeObserver implements ResizeObserver {
  constructor(_cb: ResizeObserverCallback) {
    resizeObserverConstructs += 1;
  }
  disconnect() {}
  observe() {}
  unobserve() {}
}

class CountingMutationObserver implements MutationObserver {
  constructor(_cb: MutationCallback) {
    mutationObserverConstructs += 1;
  }
  disconnect() {}
  observe() {}
  takeRecords(): MutationRecord[] {
    return [];
  }
}

globalThis.ResizeObserver = CountingResizeObserver;
globalThis.MutationObserver = CountingMutationObserver;
window.addEventListener = ((
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions
) => {
  if (type === 'scroll') scrollListenerAdds += 1;
  origAddEventListener(type, listener, options);
}) as typeof window.addEventListener;
window.getComputedStyle = (el: Element, pseudo?: string | null) => {
  computedStyleCalls += 1;

  return origGetComputedStyle(el, pseudo);
};

Object.defineProperty(window, 'innerWidth', {
  configurable: true,
  value: 1280,
});
Object.defineProperty(window, 'innerHeight', {
  configurable: true,
  value: 900,
});

try {
  const scrollArea = document.createElement('div');
  scrollArea.style.overflowY = 'auto';
  scrollArea.style.height = '760px';
  scrollArea.style.width = '1024px';
  scrollArea.getBoundingClientRect = () => new DOMRect(120, 100, 1024, 760);

  const shell = document.createElement('div');
  shell.setAttribute('data-editor-pagination-shell', 'true');
  const surfaces = document.createElement('div');
  surfaces.setAttribute('data-editor-page-surfaces', 'true');
  const editable = document.createElement('div');
  editable.setAttribute('data-editor', 'true');

  const totalHeight = 1000 * 1080 - 24;
  let scrollTopPx = 0;
  const scale = 0.75;

  surfaces.getBoundingClientRect = () =>
    new DOMRect(200, 120 - scrollTopPx, 816 * scale, totalHeight * scale);
  editable.getBoundingClientRect = () =>
    new DOMRect(200, 120 - scrollTopPx, 816 * scale, totalHeight * scale);

  const origQuerySelector = Reflect.get(surfaces, 'querySelector').bind(
    surfaces
  );

  Object.defineProperty(surfaces, 'querySelector', {
    configurable: true,
    value: (selector: string) => {
      if (selector.includes('data-editor-page-surface')) {
        pageQueryCalls += 1;
      }

      return origQuerySelector(selector);
    },
  });

  shell.append(surfaces, editable);
  scrollArea.append(shell);
  document.body.append(scrollArea);

  publishHostLayoutState(editable, bigSnapshot, null);

  const editableRef = { current: editable };
  const boxes: Array<ReturnType<typeof usePageBox>> = [null, null, null, null];

  function FourSubscribers() {
    const b0 = usePageBox(editableRef, { pageIndex: 'visible' });
    const b1 = usePageBox(editableRef, { pageIndex: 'visible' });
    const b2 = usePageBox(editableRef, { pageIndex: 'visible' });
    const b3 = usePageBox(editableRef, { pageIndex: 0 });

    React.useLayoutEffect(() => {
      boxes[0] = b0;
      boxes[1] = b1;
      boxes[2] = b2;
      boxes[3] = b3;
    });

    return null;
  }

  const { unmount } = render(React.createElement(FourSubscribers));

  assert.equal(
    resizeObserverConstructs,
    1,
    `4 concurrent subscribers must share 1 ResizeObserver, got ${resizeObserverConstructs}.`
  );
  assert.equal(
    mutationObserverConstructs,
    1,
    `4 concurrent subscribers must share 1 MutationObserver, got ${mutationObserverConstructs}.`
  );
  assert.equal(
    scrollListenerAdds,
    1,
    `4 concurrent subscribers must share 1 scroll listener, got ${scrollListenerAdds}.`
  );
  assert.equal(boxes[0]?.pageIndex, 0);
  assert.equal(boxes[0]?.effectiveScale, 0.75);

  // Scroll deep to page 750 at 75% zoom and verify O(log N) DOM queries & 0 getComputedStyle calls.
  computedStyleCalls = 0;
  pageQueryCalls = 0;
  scrollTopPx = Math.round(750 * 1080 * scale);

  act(() => {
    scrollArea.dispatchEvent(new Event('scroll'));
  });

  const scrollPageQueries = pageQueryCalls;

  assert.equal(
    computedStyleCalls,
    0,
    `Scroll tick must invoke 0 getComputedStyle calls, got ${computedStyleCalls}.`
  );
  // 3 visible subscribers share 1 O(log N) search (<= 7 candidate checks) + 1 pinned pageIndex=0 subscriber (1 check) <= 8 total vs 3,001 previously.
  assert.equal(
    scrollPageQueries <= 8,
    true,
    `1,000-page scroll across 4 subscribers exceeded O(log N) budget: ${scrollPageQueries} page queries.`
  );
  assert.equal(
    boxes[0]?.pageIndex,
    750,
    `Expected visible page 750 at 75% zoom, got ${boxes[0]?.pageIndex}.`
  );
  assert.equal(boxes[1]?.pageIndex, 750);
  assert.equal(boxes[2]?.pageIndex, 750);
  assert.equal(boxes[3]?.pageIndex, 0);

  // Synchronous resize must invalidate cached trap immediately without waiting for MutationObserver.
  scrollArea.style.transform = 'scale(0.5)';
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
  assert.equal(
    boxes[0]?.trapped,
    true,
    'Synchronous resize must refresh trap classification immediately.'
  );

  unmount();
  scrollArea.remove();
  console.log(
    `[page-box-invariants] PASS (4 subscribers -> 1 ResizeObserver/MutationObserver/scroll, 1000-page scroll: ${scrollPageQueries} page queries, 0 getComputedStyle calls)`
  );
} finally {
  globalThis.ResizeObserver = OriginalResizeObserver;
  globalThis.MutationObserver = OriginalMutationObserver;
  window.addEventListener = origAddEventListener;
  window.getComputedStyle = origGetComputedStyle;
}
