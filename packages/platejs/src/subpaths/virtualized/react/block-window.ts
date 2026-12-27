import type { ChunkDiffSpan } from '../../../core';
import { observeElementResize } from '../../../dom/clip-rect';
import { createLinearSlotView } from '../../../dom/render/linear-slot-view';
import type * as T from '../../../dom/types';
import { HeightMap } from './height-map';

const estSize = (v = 32) => (Number.isFinite(v) && v > 0 ? v : 32);
const osCount = (v = 2) => (Number.isInteger(v) && v >= 0 ? v : 2);

type SVF = NonNullable<T.MountOptions['slotView']>;
export const createVirtualizedSlotView: SVF = (el, spec, hooks, o) =>
  createLinearSlotView(
    el,
    spec,
    hooks,
    o?.isReadOnly,
    o?.editor,
    o,
    undefined,
    createBlockWindow
  );

function createBlockWindow(
  editable: HTMLElement,
  options: T.MountOptions,
  pins: ReadonlyMap<number, number>,
  redraw: () => void
) {
  const heights = new HeightMap();
  const mounted = new Map<number, T.EditorDomElement>();
  const gaps: HTMLElement[] = [];
  const subs = new Map<Element, () => void>();
  let scroller = editable;
  let est = estSize(options.estimatedBlockSize);
  let os = osCount(options.overscan);
  let vpH = options.viewportHeightPx;
  let notify: (() => void) | undefined;
  let rafId = 0;
  let lastVh = -1;
  const estimates = (n: number) => new Array<number>(n).fill(est);
  const win = () => editable.ownerDocument.defaultView;
  const metrics = () => ({
    scrollTop: Math.max(0, scroller.scrollTop),
    viewportHeight: vpH ?? scroller.clientHeight,
  });
  const indices = () => {
    const { scrollTop, viewportHeight: h } = metrics();
    const start = Math.max(0, heights.indexAt(scrollTop) - os);
    const end = Math.min(
      heights.length,
      h > 0 ? heights.indexAt(scrollTop + h) + os + 1 : start + 8
    );
    const visible = Array.from({ length: end - start }, (_, i) => i + start);
    for (const i of pins.keys()) {
      if (i >= 0 && i < heights.length && (i < start || i >= end)) {
        visible.push(i);
      }
    }
    return pins.size ? visible.sort((a, b) => a - b) : visible;
  };
  const syncGaps = () => {
    let count = 0;
    let from = 0;
    const gap = (to: number, before: HTMLElement | null) => {
      if (from >= to) return;
      let el = gaps[count];
      count += 1;
      if (!el) {
        el = Object.assign(editable.ownerDocument.createElement('div'), {
          ariaHidden: 'true',
          contentEditable: 'false',
        });
        el.setAttribute('data-editor-root-chrome-ignore', 'true');
        gaps.push(el);
      }
      const h = `${heights.offsetOf(to) - heights.offsetOf(from)}px`;
      if (el.style.height !== h) el.style.height = h;
      if (el.parentNode !== editable || el.nextSibling !== before) {
        if (before) before.before(el);
        else editable.append(el);
      }
    };
    for (const [i, el] of mounted) {
      gap(i, el);
      from = i + 1;
    }
    gap(heights.length, null);
    while (gaps.length > count) gaps.pop()?.remove();
  };
  const refresh = () => {
    const next = indices();
    if (next.length !== mounted.size || next.some((i) => !mounted.has(i))) {
      redraw();
      notify?.();
    } else syncGaps();
  };
  const measure = (entries: readonly ResizeObserverEntry[]) => {
    const vh = scroller.clientHeight;
    let changed = vh !== lastVh;
    lastVh = vh;
    for (const entry of entries) {
      const el = entry.target as T.EditorDomElement;
      const i = el.__edBlockIdx;
      if (i === undefined || mounted.get(i) !== el) continue;
      const h = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (h > 0 && Math.abs(h - heights.getHeight(i)) > 0.5) {
        heights.setHeight(i, h);
        changed = true;
      }
    }
    if (!changed || rafId) return;
    const raf = win()?.requestAnimationFrame;
    if (raf) {
      rafId = raf(() => {
        rafId = 0;
        refresh();
      });
    } else refresh();
  };
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    refresh();
  };
  const view: Partial<T.MountedBlockSlotView> = {
    attach: (_editable, container) => {
      scroller = container ?? editable;
      lastVh = scroller.clientHeight;
      scroller.addEventListener('scroll', refresh);
      subs.set(scroller, observeElementResize(scroller, measure));
    },
    getBlockOffset: (i) => ({
      height: heights.getHeight(i),
      offset: heights.offsetOf(i),
    }),
    getMountedBlockIndices: () => mounted.keys(),
    getViewportMetrics: metrics,
    onViewportChange: (fn) => {
      notify = fn;
      return () => {
        notify = undefined;
      };
    },
    revealBlock: (i) => {
      if (i < 0 || i >= heights.length) return false;
      if (!mounted.has(i)) scrollTo(heights.offsetOf(i));
      return mounted.has(i);
    },
    scrollTo,
    updateViewportOptions: (patch) => {
      const nEst = estSize(patch.estimatedBlockSize ?? est);
      const nOs = osCount(patch.overscan ?? os);
      const nVh = patch.viewportHeightPx ?? vpH;
      if (nEst === est && nOs === os && nVh === vpH) return;
      if (nEst !== est) {
        est = nEst;
        const next = estimates(heights.length);
        for (const i of mounted.keys()) next[i] = heights.getHeight(i);
        heights.reset(next);
      }
      os = nOs;
      vpH = nVh;
      refresh();
    },
  };
  return {
    destroy: () => {
      if (rafId) win()?.cancelAnimationFrame?.(rafId);
      rafId = 0;
      scroller.removeEventListener('scroll', refresh);
      subs.forEach((stop) => stop());
      subs.clear();
      mounted.clear();
    },
    indices,
    mounted,
    reset: (n: number) => heights.reset(estimates(n)),
    splice: (spans: readonly ChunkDiffSpan[]) => {
      for (const s of spans) {
        const rem = s.prevEnd - s.prevStart;
        const add = s.nextEnd - s.nextStart;
        if (rem !== add) heights.splice(s.nextStart, rem, estimates(add));
      }
    },
    sync: (next: Map<number, T.EditorDomElement>) => {
      for (const [i, el] of mounted) {
        if (next.get(i) === el) continue;
        subs.get(el)?.();
        subs.delete(el);
      }
      mounted.clear();
      for (const [i, el] of next) {
        mounted.set(i, el);
        if (!subs.has(el)) subs.set(el, observeElementResize(el, measure));
      }
      syncGaps();
    },
    view,
  };
}
