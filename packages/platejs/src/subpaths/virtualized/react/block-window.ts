import type { ChunkDiffSpan, Descendant, NodeKey } from '../../../core';
import { setRuntimeStyle } from '../../../dom/dom-tree';
import { keyOf } from '../../../dom/render/dom-queries';
import { createLinearSlotView } from '../../../dom/render/linear-slot-view';
import type { createSlotPinRegistry } from '../../../dom/render/reconciler-core';
import { adjustVirtualHideSuppress } from '../../../dom/selection-writes';
import type * as T from '../../../dom/types';
import { HeightMap } from './height-map';

const estSize = (v = 32) => (Number.isFinite(v) && v > 0 ? v : 32);
const osCount = (v = 2) => (Number.isInteger(v) && v >= 0 ? v : 2);
const isScrollY = (
  el: HTMLElement | null | undefined,
  own = false
): boolean => {
  const cs = el?.ownerDocument.defaultView?.getComputedStyle(el);
  const oy = cs?.overflowY ?? el?.style.overflowY ?? '';
  return (
    /(?:auto|scroll|overlay)/.test(oy) &&
    (!own ||
      oy === 'scroll' ||
      Boolean(el?.style.overflowY) ||
      cs?.overflowX !== 'hidden' ||
      cs?.maxHeight !== 'none' ||
      (el ? el.scrollHeight > el.clientHeight + 1 : false))
  );
};
const boxH = (el: HTMLElement, entry?: ResizeObserverEntry): number => {
  const h =
    entry?.borderBoxSize?.[0]?.blockSize ||
    entry?.contentRect?.height ||
    el.getBoundingClientRect().height;
  return Number.isFinite(h) && h > 0 ? h : 0;
};

export function createVirtualizedSlotView(
  el: HTMLElement,
  spec: Parameters<NonNullable<T.MountOptions['slotView']>>[1],
  hooks?: Parameters<NonNullable<T.MountOptions['slotView']>>[2],
  o?: Parameters<NonNullable<T.MountOptions['slotView']>>[3]
) {
  return createLinearSlotView(
    el,
    spec,
    hooks,
    o?.isReadOnly,
    o?.editor,
    o,
    undefined,
    createBlockWindow
  );
}

function createBlockWindow(
  editable: HTMLElement,
  options: T.MountOptions,
  pinReg: ReturnType<typeof createSlotPinRegistry>,
  redraw: () => void
) {
  const pins = pinReg.masks;
  const heights = new HeightMap();
  const measured = new Set<number>();
  const mounted = new Map<number, T.EditorDomElement>();
  const gaps: HTMLElement[] = [];
  const obsRows = new Set<Element>();
  let container: HTMLElement | null = null;
  let scroller: HTMLElement | null = editable;
  let useWin = false;
  let est = estSize(options.estimatedBlockSize);
  let os = osCount(options.overscan);
  let vpH = options.viewportHeightPx;
  let notify: (() => void) | undefined;
  let rafId = 0;
  let lastVh = -1;
  let anchoring = false;
  let rowRo: ResizeObserver | null = null;
  let scrollerRo: ResizeObserver | null = null;
  let obsScroller: Element | null = null;
  let boundEl: HTMLElement | null = null;
  let winBound = false;
  let prevAnchor = '';
  const estimates = (n: number) => new Array<number>(n).fill(est);
  const win = () => editable.ownerDocument.defaultView;
  const vpTop = () =>
    useWin ? 0 : (scroller ?? editable).getBoundingClientRect().top;
  const metrics = () =>
    useWin
      ? {
          scrollTop: Math.max(0, -editable.getBoundingClientRect().top),
          viewportHeight: vpH ?? win()?.innerHeight ?? 0,
        }
      : {
          scrollTop: Math.max(0, (scroller ?? editable).scrollTop),
          viewportHeight: vpH ?? (scroller ?? editable).clientHeight,
        };
  const shiftScroll = (d: number) => {
    if (Math.abs(d) <= 0.5) return;
    anchoring = true;
    try {
      if (useWin) win()?.scrollBy(0, d);
      else if (scroller) scroller.scrollTop += d;
    } finally {
      anchoring = false;
    }
  };
  const resolveScroller = () => {
    const { body, documentElement } = editable.ownerDocument;
    let next: HTMLElement | null = null;
    for (
      let cur: HTMLElement | null =
        container && container !== editable && isScrollY(container)
          ? container
          : isScrollY(editable, true)
            ? editable
            : (container ?? editable.parentElement);
      cur && cur !== documentElement && cur !== body;
      cur = cur.parentElement
    ) {
      if (isScrollY(cur)) {
        next = cur;
        break;
      }
    }
    scroller =
      next ?? (vpH !== undefined || !editable.isConnected ? editable : null);
    useWin = scroller === null;
    if (boundEl !== scroller) {
      boundEl?.removeEventListener('scroll', onScroll);
      scroller?.addEventListener('scroll', onScroll, { passive: true });
      boundEl = scroller;
    }
    const roTarget = scroller ?? editable;
    if (scrollerRo && obsScroller !== roTarget) {
      if (obsScroller) scrollerRo.unobserve(obsScroller);
      scrollerRo.observe(roTarget);
      obsScroller = roTarget;
    }
  };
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
        for (const a of [
          'data-editor-root-chrome-ignore',
          'data-editor-viewport-boundary',
          'data-editor-viewport-spacer',
        ]) {
          el.setAttribute(a, 'true');
        }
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
      adjustVirtualHideSuppress(editable, 1);
      try {
        redraw();
      } finally {
        adjustVirtualHideSuppress(editable, -1);
      }
      notify?.();
    } else syncGaps();
  };
  const onScroll = () => !anchoring && refresh();
  const onWinResize = () => {
    resolveScroller();
    refresh();
  };
  const scheduleRefresh = () => {
    if (rafId) return;
    const raf = win()?.requestAnimationFrame;
    if (raf) {
      rafId = raf(() => {
        rafId = 0;
        refresh();
      });
    } else refresh();
  };
  const measureAndApply = (
    i: number,
    el: T.EditorDomElement,
    entry?: ResizeObserverEntry
  ): number | null => {
    const h = boxH(el, entry);
    const oldH = heights.getHeight(i);
    if (h <= 0) return null;
    measured.add(i);
    if (Math.abs(h - oldH) <= 0.01) return null;
    heights.setHeight(i, h);
    return h - oldH;
  };
  const onRowResize = (entries: readonly ResizeObserverEntry[]) => {
    const { scrollTop } = metrics();
    const top = vpTop();
    let changed = false;
    let delta = 0;
    for (const entry of entries) {
      const el = entry.target as T.EditorDomElement;
      const i = el.__edBlockIdx;
      if (i === undefined || mounted.get(i) !== el) continue;
      const above =
        scrollTop > 0 &&
        (el.getBoundingClientRect().top < top - 1 ||
          heights.offsetOf(i) + heights.getHeight(i) <= scrollTop + 1);
      const d = measureAndApply(i, el, entry);
      if (d !== null) {
        changed = true;
        if (above) delta += d;
      }
    }
    if (changed) {
      syncGaps();
      shiftScroll(delta);
      scheduleRefresh();
    }
  };
  const onScrollerResize = () => {
    resolveScroller();
    const vh = metrics().viewportHeight;
    if (vh !== lastVh) {
      lastVh = vh;
      scheduleRefresh();
    }
  };
  const scrollTo = (top: number) => {
    resolveScroller();
    if (useWin) {
      const w = win();
      if (w) {
        w.scrollTo({
          behavior: 'instant',
          top: Math.max(
            0,
            editable.getBoundingClientRect().top + w.scrollY + top
          ),
        });
      }
    } else if (scroller) scroller.scrollTop = top;
    refresh();
  };
  const pin =
    (fn: typeof pinReg.pinBlock) => (i: number, r: T.SlotPinReason) => {
      fn(i, r);
      if (r === 'selection') refresh();
    };
  const view: Partial<T.MountedBlockSlotView> = {
    attach: (_editable, c) => {
      container = c ?? null;
      prevAnchor = editable.style.overflowAnchor;
      editable.style.overflowAnchor = 'none';
      const RO = win()?.ResizeObserver;
      if (RO) {
        rowRo = new RO(onRowResize);
        scrollerRo = new RO(onScrollerResize);
      }
      resolveScroller();
      lastVh = metrics().viewportHeight;
      const w = win();
      if (w && !winBound) {
        w.addEventListener('scroll', onScroll, { passive: true });
        w.addEventListener('resize', onWinResize, { passive: true });
        winBound = true;
      }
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
    pinBlock: pin(pinReg.pinBlock),
    revealBlock: (i) => {
      if (i < 0 || i >= heights.length || mounted.has(i)) return false;
      scrollTo(heights.offsetOf(i));
      return mounted.has(i);
    },
    scrollTo,
    unpinBlock: pin(pinReg.unpinBlock),
    updateViewportOptions: (p) => {
      const [nEst, nOs, nVh] = [
        estSize(p.estimatedBlockSize ?? est),
        osCount(p.overscan ?? os),
        p.viewportHeightPx ?? vpH,
      ];
      if (nEst === est && nOs === os && nVh === vpH) return;
      if (nEst !== est) {
        est = nEst;
        const next = estimates(heights.length);
        for (const i of measured) {
          if (i < next.length) next[i] = heights.getHeight(i);
        }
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
      editable.style.overflowAnchor = prevAnchor;
      boundEl?.removeEventListener('scroll', onScroll);
      if (winBound) {
        win()?.removeEventListener('scroll', onScroll);
        win()?.removeEventListener('resize', onWinResize);
      }
      rowRo?.disconnect();
      scrollerRo?.disconnect();
      boundEl = null;
      rowRo = null;
      scrollerRo = null;
      obsScroller = null;
      winBound = false;
      obsRows.clear();
      mounted.clear();
      measured.clear();
    },
    indices,
    mounted,
    prune: (
      nextIdx: readonly number[],
      at: (i: number) => Descendant | null | undefined,
      rk: (n: Descendant) => NodeKey,
      detach: (el: T.EditorDomElement) => void
    ) => {
      const keep = new Set<NodeKey>();
      for (const i of nextIdx) {
        const n = at(i);
        if (n) keep.add(rk(n));
      }
      for (const el of mounted.values()) {
        const k = keyOf(el, rk);
        if (k === undefined || !keep.has(k)) detach(el);
      }
    },
    reset: (n: number) => {
      measured.clear();
      heights.reset(estimates(n));
    },
    splice: (spans: readonly ChunkDiffSpan[]) => {
      for (const s of spans) {
        const [rem, add] = [s.prevEnd - s.prevStart, s.nextEnd - s.nextStart];
        if (rem !== add) heights.splice(s.nextStart, rem, estimates(add));
        if (measured.size) {
          const prev = [...measured];
          measured.clear();
          for (const idx of prev) {
            if (idx < s.nextStart) measured.add(idx);
            else if (idx >= s.prevEnd) measured.add(idx + add - rem);
          }
        }
      }
    },
    sync: (next: Map<number, T.EditorDomElement>) => {
      const { scrollTop } = metrics();
      const top = vpTop();
      let anchorIdx = -1;
      if (scrollTop > 0) {
        for (const [i, el] of mounted) {
          if (next.has(i) && el.getBoundingClientRect().bottom > top + 1) {
            anchorIdx = i;
            break;
          }
        }
      }
      const nextEls = new Set<Element>(next.values());
      for (const el of obsRows) {
        if (!nextEls.has(el)) {
          rowRo?.unobserve(el);
          obsRows.delete(el);
        }
      }
      const added: Array<[number, T.EditorDomElement]> = [];
      mounted.clear();
      for (const [i, el] of next) {
        el.__edBlockIdx = i;
        if (el.getAttribute('data-index') !== String(i)) {
          el.setAttribute('data-index', String(i));
        }
        if (el.getAttribute('data-virtual-slot') !== 'true') {
          el.setAttribute('data-virtual-slot', 'true');
          setRuntimeStyle(el, 'virtual', {
            'margin-bottom': '0',
            'margin-top': '0',
          });
        }
        mounted.set(i, el);
        if (!obsRows.has(el)) {
          rowRo?.observe(el, { box: 'border-box' });
          obsRows.add(el);
          added.push([i, el]);
        }
      }
      syncGaps();
      if (added.length && editable.isConnected) {
        let delta = 0;
        let changed = false;
        for (const [i, el] of added) {
          const d = measureAndApply(i, el);
          if (d !== null) {
            changed = true;
            if (scrollTop > 0 && anchorIdx >= 0 && i < anchorIdx) delta += d;
          }
        }
        if (changed) {
          syncGaps();
          shiftScroll(delta);
        }
      }
    },
    view,
  };
}
