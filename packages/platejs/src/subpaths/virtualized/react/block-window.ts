import type { ChunkDiffSpan } from '../../../core';
import { observeElementResize } from '../../../dom/clip-rect';
import { createLinearSlotView } from '../../../dom/render/linear-slot-view';
import type {
  EditorDomElement,
  MountedBlockSlotView,
  MountOptions,
} from '../../../dom/types';
import { HeightMap } from './height-map';

const estimateSize = (value = 32) =>
  Number.isFinite(value) && value > 0 ? value : 32;
const overscanCount = (value = 2) =>
  Number.isInteger(value) && value >= 0 ? value : 2;

export const createVirtualizedSlotView: NonNullable<
  MountOptions['slotView']
> = (editable, spec, hooks, options) =>
  createLinearSlotView(
    editable,
    spec,
    hooks,
    options?.isReadOnly,
    options?.editor,
    options,
    undefined,
    createBlockWindow
  );

function createBlockWindow(
  editable: HTMLElement,
  options: MountOptions,
  pins: ReadonlyMap<number, number>,
  redraw: () => void
) {
  const heights = new HeightMap();
  const mounted = new Map<number, EditorDomElement>();
  const gaps: HTMLElement[] = [];
  let scroller = editable;
  let estimate = estimateSize(options.estimatedBlockSize);
  const estimates = (count: number) => new Array<number>(count).fill(estimate);
  let overscan = overscanCount(options.overscan);
  let viewportHeight = options.viewportHeightPx;
  let notify: (() => void) | undefined;

  const metrics = () => ({
    scrollTop: Math.max(0, scroller.scrollTop),
    viewportHeight: viewportHeight ?? scroller.clientHeight,
  });
  const indices = () => {
    const { scrollTop, viewportHeight: height } = metrics();
    const start = Math.max(0, heights.indexAt(scrollTop) - overscan);
    const end = Math.min(
      heights.length,
      height > 0
        ? heights.indexAt(scrollTop + height) + overscan + 1
        : start + 8
    );
    const visible = Array.from({ length: end - start }, (_, i) => i + start);
    if (pins.size) {
      for (const i of pins.keys()) {
        if (i >= 0 && i < heights.length && (i < start || i >= end)) {
          visible.push(i);
        }
      }
      visible.sort((a, b) => a - b);
    }
    return visible;
  };
  const syncGaps = () => {
    let count = 0;
    let from = 0;
    const gap = (to: number, before: HTMLElement | null) => {
      if (from >= to) return;
      let el = gaps[count];
      count += 1;
      if (!el) {
        el = editable.ownerDocument.createElement('div');
        el.setAttribute('data-editor-root-chrome-ignore', 'true');
        el.setAttribute('contenteditable', 'false');
        el.setAttribute('aria-hidden', 'true');
        gaps.push(el);
      }
      const height = `${heights.offsetOf(to) - heights.offsetOf(from)}px`;
      if (el.style.height !== height) el.style.height = height;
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
  const subscriptions = new Map<Element, () => void>();
  const measure = (entries: readonly ResizeObserverEntry[]) => {
    for (const entry of entries) {
      const el = entry.target as EditorDomElement;
      const i = el.__edBlockIdx;
      if (i === undefined || mounted.get(i) !== el) continue;
      const height =
        entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (height > 0) heights.setHeight(i, height);
    }
    refresh();
  };
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    refresh();
  };
  const view = {
    attach: (_editable, container) => {
      scroller = container ?? editable;
      scroller.addEventListener('scroll', refresh);
      subscriptions.set(scroller, observeElementResize(scroller, measure));
    },
    getBlockOffset: (i) => ({
      height: heights.getHeight(i),
      offset: heights.offsetOf(i),
    }),
    getMountedBlockIndices: () => mounted.keys(),
    getViewportMetrics: metrics,
    onViewportChange: (listener) => {
      notify = listener;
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
      const nextEstimate = estimateSize(patch.estimatedBlockSize ?? estimate);
      if (nextEstimate !== estimate) {
        estimate = nextEstimate;
        const next = estimates(heights.length);
        for (const i of mounted.keys()) next[i] = heights.getHeight(i);
        heights.reset(next);
      }
      overscan = overscanCount(patch.overscan ?? overscan);
      viewportHeight = patch.viewportHeightPx ?? viewportHeight;
      refresh();
    },
  } satisfies Partial<MountedBlockSlotView>;
  return {
    destroy: () => {
      scroller.removeEventListener('scroll', refresh);
      for (const stop of subscriptions.values()) stop();
      subscriptions.clear();
      mounted.clear();
    },
    indices,
    mounted,
    reset: (count: number) => heights.reset(estimates(count)),
    splice: (spans: readonly ChunkDiffSpan[]) => {
      for (const span of spans) {
        const removed = span.prevEnd - span.prevStart;
        const added = span.nextEnd - span.nextStart;
        if (removed !== added) {
          heights.splice(span.nextStart, removed, estimates(added));
        }
      }
    },
    sync: (next: Map<number, EditorDomElement>) => {
      for (const [i, el] of mounted) {
        if (next.get(i) !== el) {
          subscriptions.get(el)?.();
          subscriptions.delete(el);
        }
      }
      mounted.clear();
      for (const [i, el] of next) {
        mounted.set(i, el);
        if (!subscriptions.has(el)) {
          subscriptions.set(el, observeElementResize(el, measure));
        }
      }
      syncGaps();
    },
    view,
  };
}
