import type { Editor } from '../../../core';
import { getEditableElement } from '../../../core';
import { setRuntimeStyle } from '../../../dom/dom-tree';
import {
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageRect,
  type PageSettings,
  type ResolvedPageMetrics,
  resolvePageMetrics,
} from '../../../pagination';
import type { VirtualizedPaginationChildConfig } from '../../../react/pagination-bridge';
import {
  type BlockFlowHints,
  type BlockMargins,
  PAGE_OVERLAY_OVERSCAN,
  PAGE_OVERLAY_WINDOW_THRESHOLD,
  type PageSliceState,
  type ScrollWindowMetrics,
} from './types';

export function resolveZoomFromRect(
  editable: HTMLElement,
  editableRect: DOMRect
): number {
  const offsetW = editable.offsetWidth;
  if (offsetW <= 0) return 1;
  const ratio = editableRect.width / offsetW;
  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
}

export function resolveZoom(editable: HTMLElement): number {
  if (editable.offsetWidth <= 0) return 1;
  return resolveZoomFromRect(editable, editable.getBoundingClientRect());
}

export function getDirectBlockKey(el: HTMLElement, index: number): string {
  const direct =
    el.getAttribute('data-editor-node-key') ??
    el.getAttribute('data-widget-key');
  if (direct) return direct;
  const nested = el.querySelector<HTMLElement>(
    ':scope [data-editor-node="element"][data-editor-node-key], :scope [data-widget-key]'
  );
  return (
    nested?.getAttribute('data-editor-node-key') ??
    nested?.getAttribute('data-widget-key') ??
    `idx:${index}`
  );
}

export function blockFlowFlags(hints: BlockFlowHints): number {
  return (
    (hints.pageBreakBefore ? 1 : 0) |
    (hints.keepWithNext ? 2 : 0) |
    (hints.keepLinesTogether ? 4 : 0)
  );
}

export function flowHintsFromFlags(flags: number): BlockFlowHints {
  return {
    ...(flags & 1 ? { pageBreakBefore: true } : {}),
    ...(flags & 2 ? { keepWithNext: true } : {}),
    ...(flags & 4 ? { keepLinesTogether: true } : {}),
  };
}

export function readBlockFlowHints(el: HTMLElement): BlockFlowHints {
  const target =
    el.getAttribute('data-editor-node') === 'element'
      ? el
      : (el.querySelector<HTMLElement>(':scope [data-editor-node="element"]') ??
        el);
  const hasAttr = (name: string) =>
    el.getAttribute(name) === 'true' ||
    (target !== el && target.getAttribute(name) === 'true');
  const pageBreakBefore = hasAttr('data-editor-page-break-before');
  const keepWithNext = hasAttr('data-editor-keep-with-next');
  const keepLinesTogether = hasAttr('data-editor-keep-lines-together');
  return {
    ...(keepLinesTogether ? { keepLinesTogether: true } : {}),
    ...(keepWithNext ? { keepWithNext: true } : {}),
    ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
  };
}

export function isVirtualSpacerElement(el: Element): boolean {
  return (
    el.hasAttribute('data-editor-viewport-spacer') ||
    el.hasAttribute('data-virtual-spacer')
  );
}

export function collectDirectBlocks(editable: HTMLElement): Readonly<{
  blockByKey: Map<string, HTMLElement>;
  elements: HTMLElement[];
  keys: string[];
}> {
  const elements: HTMLElement[] = [];
  const keys: string[] = [];
  const blockByKey = new Map<string, HTMLElement>();

  for (const child of editable.children) {
    if (
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-editor-root-chrome-ignore') ||
      isVirtualSpacerElement(child)
    ) {
      continue;
    }
    const key = getDirectBlockKey(child, elements.length);
    elements.push(child);
    keys.push(key);
    blockByKey.set(key, child);
  }

  return { blockByKey, elements, keys };
}

export function findOwnedTable(blockEl: HTMLElement): HTMLTableElement | null {
  const table =
    typeof HTMLTableElement !== 'undefined' &&
    blockEl instanceof HTMLTableElement
      ? blockEl
      : blockEl.querySelector('table');
  if (!table) return null;

  const closestEditor = table.closest('[data-editor]');
  if (closestEditor && closestEditor !== blockEl.closest('[data-editor]')) {
    return null;
  }

  const blockKey =
    blockEl.getAttribute('data-editor-node-key') ??
    blockEl.getAttribute('data-widget-key');
  const blockNodeType = blockEl.getAttribute('data-node-type');
  const blockIsTableHost =
    blockNodeType === 'table' ||
    (blockNodeType === null &&
      (blockEl.getAttribute('data-editor-widget') === 'element' ||
        blockEl.hasAttribute('data-editor-widget-host')));

  let cur: HTMLElement | null = table;
  let seenTableElement = false;
  while (cur && cur !== blockEl) {
    if (
      cur.hasAttribute('data-editor-widget-host') ||
      cur.hasAttribute('data-widget-portal') ||
      cur.hasAttribute('data-widget-content')
    ) {
      cur = cur.parentElement;
      continue;
    }
    const isElementNode =
      cur.getAttribute('data-editor-node') === 'element' ||
      cur.getAttribute('data-editor-widget') === 'element';
    if (isElementNode) {
      const curKey =
        cur.getAttribute('data-editor-node-key') ??
        cur.getAttribute('data-widget-key');
      if (blockKey && curKey && curKey === blockKey) {
        cur = cur.parentElement;
        continue;
      }
      if (
        blockIsTableHost &&
        cur.getAttribute('data-node-type') === 'table' &&
        !seenTableElement
      ) {
        seenTableElement = true;
        cur = cur.parentElement;
        continue;
      }
      if (seenTableElement) return null;
      seenTableElement = true;
    }
    cur = cur.parentElement;
  }

  if (
    seenTableElement &&
    !blockIsTableHost &&
    blockEl.getAttribute('data-editor-node') === 'element'
  ) {
    return null;
  }
  return table;
}

export function readBreakMarginSignature(
  el: HTMLElement,
  prevEl: HTMLElement | undefined
): string {
  return `${el.style.marginTop}|${el.className}|${el.tagName}|${prevEl?.style.marginBottom ?? ''}|${prevEl?.className ?? ''}|${prevEl?.tagName ?? ''}`;
}

export function clearEditablePaginationAttrs(editable: HTMLElement): void {
  editable.removeAttribute('data-editor-paged');
  editable.removeAttribute('data-editor-paged-id');
  editable.removeAttribute('data-editor-pagination-measuring');
  for (const child of Array.from(editable.children)) {
    if (child instanceof HTMLElement) {
      if (child.getAttribute('data-editor-paged-spacer') === 'true') {
        child.remove();
        continue;
      }
      child.removeAttribute('data-editor-page-gap');
      setRuntimeStyle(child, 'pagination', { '--editor-page-gap': null });
      child.removeAttribute('data-editor-page-col');
    }
  }
  const placed = editable.querySelectorAll<HTMLElement>(
    '[data-editor-page-placed-insertion="true"]'
  );
  for (const el of placed) {
    el.removeAttribute('data-editor-page-placed-insertion');
  }
}

export function sameVirtualizedChildConfig(
  a: VirtualizedPaginationChildConfig | null,
  b: VirtualizedPaginationChildConfig | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.estimatedBlockSize !== b.estimatedBlockSize ||
    a.overscan !== b.overscan ||
    a.printing !== b.printing ||
    a.rootElement !== b.rootElement ||
    a.scrollElement !== b.scrollElement ||
    a.retainedIndexes.length !== b.retainedIndexes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.retainedIndexes.length; i += 1) {
    if (a.retainedIndexes[i] !== b.retainedIndexes[i]) return false;
  }
  return true;
}

export function createPageLayoutPage(
  index: number,
  top: number,
  metrics: ResolvedPageMetrics,
  sectionIndex = 0,
  sectionPageIndex = index
): PageLayoutPage {
  const contentRect: PageRect = Object.freeze({
    height: metrics.contentHeight,
    left: metrics.margins.left,
    top: metrics.margins.top,
    width: metrics.contentWidth,
  });
  return Object.freeze({
    bodyRect: contentRect,
    contentRect,
    height: metrics.pageHeight,
    index,
    sectionIndex,
    sectionPageIndex,
    top,
    width: metrics.pageWidth,
  });
}

export function totalPagesHeight(
  pages: readonly PageLayoutPage[],
  metrics: ResolvedPageMetrics
): number {
  const last = pages.at(-1);
  if (!last) return metrics.pageHeight;
  return last.top + last.height;
}

export function buildInitialPageLayoutSnapshot(
  pageCount: number,
  settings: PageSettings,
  pageGap: number
): PageLayoutSnapshot {
  const metrics = resolvePageMetrics(settings, pageGap);
  const count = Math.max(1, pageCount);
  const pages: PageLayoutPage[] = [];
  for (let i = 0; i < count; i += 1) {
    pages.push(createPageLayoutPage(i, i * metrics.pageStride, metrics, 0, i));
  }
  return Object.freeze({
    converged: true,
    iterations: 1,
    pageCount: count,
    pageGap: metrics.pageGap,
    pages: Object.freeze(pages),
    settled: true,
    settings,
  });
}

function computeMissingIndexRanges(
  mountedIndexSet: ReadonlySet<number>,
  count: number
): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  let rangeStart = -1;
  for (let i = 0; i < count; i += 1) {
    if (mountedIndexSet.has(i)) {
      if (rangeStart >= 0) {
        ranges.push([rangeStart, i - 1]);
        rangeStart = -1;
      }
    } else if (rangeStart < 0) {
      rangeStart = i;
    }
  }
  if (rangeStart >= 0) {
    ranges.push([rangeStart, count - 1]);
  }
  return ranges;
}

function computePagedSpacerHeight(
  state: PageSliceState,
  metrics: ResolvedPageMetrics,
  blockMargins: ReadonlyMap<string, BlockMargins>,
  startIndex: number,
  endIndex: number
): number {
  const count = state.keys.length;
  const prevBlockKey = startIndex > 0 ? state.keys[startIndex - 1] : undefined;
  const nextBlockKey =
    endIndex + 1 < count ? state.keys[endIndex + 1] : undefined;
  const prevMarginBottom = prevBlockKey
    ? (blockMargins.get(prevBlockKey)?.marginBottom ?? 0)
    : 0;
  const nextMarginTop = nextBlockKey
    ? (blockMargins.get(nextBlockKey)?.marginTop ?? 0)
    : 0;
  const rangeStartTop =
    startIndex === 0
      ? metrics.margins.top
      : (state.blockTops[startIndex - 1] ?? 0) +
        (state.heights[startIndex - 1] ?? 0) +
        prevMarginBottom;
  const rangeEndTop =
    endIndex + 1 < count
      ? (state.blockTops[endIndex + 1] ?? 0) - nextMarginTop
      : totalPagesHeight(state.pages, metrics) - metrics.margins.bottom;
  return Math.max(0, rangeEndTop - rangeStartTop);
}

export function syncPagedViewportSpacers(
  editable: HTMLElement,
  state: PageSliceState,
  metrics: ResolvedPageMetrics,
  blockMargins: ReadonlyMap<string, BlockMargins>,
  mountedByIndex: ReadonlyMap<number, HTMLElement>,
  mountedIndexSet: ReadonlySet<number>,
  totalCount: number
): void {
  const doc = editable.ownerDocument;
  const existingById = new Map<string, HTMLElement>();
  for (const child of Array.from(editable.children)) {
    if (
      child instanceof HTMLElement &&
      child.getAttribute('data-editor-paged-spacer') === 'true'
    ) {
      const id = child.getAttribute('data-editor-dom-coverage-boundary') ?? '';
      if (id && !existingById.has(id)) {
        existingById.set(id, child);
      } else {
        child.remove();
      }
    }
  }

  const missingRanges = computeMissingIndexRanges(mountedIndexSet, totalCount);
  const kept = new Set<HTMLElement>();

  for (const [startIndex, endIndex] of missingRanges) {
    const boundaryId = `paged-gap:${startIndex}-${endIndex}`;
    const height = computePagedSpacerHeight(
      state,
      metrics,
      blockMargins,
      startIndex,
      endIndex
    );
    let spacer = existingById.get(boundaryId);
    if (!spacer) {
      spacer = doc.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      spacer.setAttribute('contenteditable', 'false');
      spacer.setAttribute('data-editor-dom-coverage-boundary', boundaryId);
      spacer.setAttribute('data-editor-paged-spacer', 'true');
      spacer.setAttribute('data-editor-root-chrome-ignore', 'true');
      spacer.setAttribute('data-editor-viewport-spacer', 'true');
      spacer.style.pointerEvents = 'none';
      spacer.style.margin = '0';
      spacer.style.padding = '0';
      spacer.style.border = '0';
      spacer.style.width = '100%';
    }
    const heightPx = `${Math.max(0, Math.round(height * 100) / 100)}px`;
    if (spacer.style.height !== heightPx) {
      spacer.style.height = heightPx;
    }

    const nextBlockEl =
      endIndex + 1 < totalCount ? mountedByIndex.get(endIndex + 1) : undefined;
    if (nextBlockEl && nextBlockEl.parentNode === editable) {
      if (
        spacer.parentNode !== editable ||
        spacer.nextSibling !== nextBlockEl
      ) {
        nextBlockEl.before(spacer);
      }
    } else if (spacer.parentNode !== editable || spacer.nextSibling !== null) {
      editable.appendChild(spacer);
    }
    kept.add(spacer);
  }

  for (const spacer of existingById.values()) {
    if (!kept.has(spacer)) {
      spacer.remove();
    }
  }
}

export function findPaginationScrollContainer(
  el: HTMLElement
): HTMLElement | null {
  const win = el.ownerDocument.defaultView;
  if (!win) return null;
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== el.ownerDocument.documentElement) {
    if (!cur.hasAttribute('data-editor-pagination-shell')) {
      const style = win.getComputedStyle(cur);
      const oy = style.overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

export function readPaginationScrollMetrics(
  editable: HTMLElement,
  scroller: HTMLElement | null
): ScrollWindowMetrics {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const editableRect = editable.getBoundingClientRect();
  const zoom = resolveZoomFromRect(editable, editableRect);

  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const relativeTop = Math.max(
      0,
      (scrollerRect.top - editableRect.top) / zoom
    );
    const scrollerZoom = resolveZoomFromRect(scroller, scrollerRect);
    const rawViewportHeight =
      scroller.clientHeight > 0
        ? scroller.clientHeight * scrollerZoom
        : scrollerRect.height > 0
          ? scrollerRect.height
          : win?.innerHeight || 900;
    return {
      scrollTop: relativeTop,
      viewportHeight: rawViewportHeight / zoom,
    };
  }

  const relativeTop = Math.max(0, -editableRect.top / zoom);
  const viewportHeight =
    (win?.innerHeight || doc.documentElement.clientHeight || 900) / zoom;
  return { scrollTop: relativeTop, viewportHeight };
}

export function findPageRangeInBounds(
  pages: readonly PageLayoutPage[],
  startY: number,
  endY: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  const count = pages.length;
  if (count === 0) return { endIndex: -1, startIndex: 0 };

  const clampedStart = Math.max(0, startY);
  const clampedEnd = Math.max(clampedStart, endY);

  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const page = pages[mid];
    if (page && page.top + page.height < clampedStart) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const firstVisible = lo;

  lo = firstVisible;
  hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const page = pages[mid];
    if (page && page.top <= clampedEnd) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return {
    endIndex: Math.min(count - 1, lo + overscan),
    startIndex: Math.max(0, firstVisible - overscan),
  };
}

export function findVisiblePageRange(
  pages: readonly PageLayoutPage[],
  scrollTop: number,
  viewportHeight: number,
  overscan = PAGE_OVERLAY_OVERSCAN
): Readonly<{ endIndex: number; startIndex: number }> {
  const count = pages.length;
  if (count === 0) return { endIndex: -1, startIndex: 0 };
  if (count <= PAGE_OVERLAY_WINDOW_THRESHOLD) {
    return { endIndex: count - 1, startIndex: 0 };
  }
  const startY = Math.max(0, scrollTop);
  const endY = startY + Math.max(1, viewportHeight);
  return findPageRangeInBounds(pages, startY, endY, overscan);
}

export function findEditableInside(
  surface: HTMLDivElement | null,
  editor: Editor | null
): HTMLElement | null {
  if (surface) {
    const candidates = surface.querySelectorAll<HTMLElement>(
      '[data-editor="true"], [contenteditable="true"]'
    );
    for (const candidate of candidates) {
      if (candidate.closest('[data-editor-page-breaks="true"]') !== null) {
        continue;
      }
      return candidate;
    }
  }
  const fromApi = editor ? getEditableElement(editor) : undefined;
  return typeof HTMLElement !== 'undefined' &&
    fromApi instanceof HTMLElement &&
    fromApi.closest('[data-editor-page-breaks="true"]') === null
    ? fromApi
    : null;
}
