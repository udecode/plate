import type { CompiledSchema, Descendant, NodeKey } from '../core';
import { estimateBlockHeight, FenwickHeights } from './fenwick';
import { createBlockElementFromHtml } from './html-render';
import type {
  DOMSpec,
  EditorDomElement,
  MountedBlockSlotView,
  SlotPinReason,
  WidgetHoleHooks,
} from './types';

interface ToroidalSlot {
  blockEl: EditorDomElement | null;
  blockIndex: number;
  hidden: boolean;
  lastY: number;
  readonly wrapper: HTMLDivElement;
}

const PIN_SELECTION = 1 << 0;
const PIN_COMPOSITION = 1 << 1;
const PIN_WIDGET = 1 << 2;

const pinBit = (reason: SlotPinReason): number =>
  reason === 'selection'
    ? PIN_SELECTION
    : reason === 'composition'
      ? PIN_COMPOSITION
      : PIN_WIDGET;

/**
 * Zero-detach toroidal translate3d virtualized slot pool.
 * Reuses a fixed ring of persistent DOM wrappers across scroll ticks with
 * Float64Array Fenwick heights, ResizeObserver measurement, and strict pinning.
 */
export function createToroidalSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  options?: {
    readonly overscan?: number;
    readonly schema?: CompiledSchema;
    readonly viewportHeightPx?: number;
  }
): MountedBlockSlotView {
  const doc = editable.ownerDocument;
  const heights = new FenwickHeights(256);
  const overscan = Math.max(2, options?.overscan ?? 8);
  const viewportHeightPx = options?.viewportHeightPx ?? 600;
  let scrollEl: HTMLElement | null = null;
  let currentChildren: readonly Descendant[] = [];
  let childrenProvider: (() => readonly Descendant[]) | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;
  let lastMinHeight = '';

  const slots: ToroidalSlot[] = [];
  const wrapperToSlot = new Map<Element, ToroidalSlot>();
  const blockToSlot = new Map<number, ToroidalSlot>();
  const pinMasks = new Map<number, number>();
  const viewportListeners = new Set<() => void>();

  const getChildren = (): readonly Descendant[] =>
    childrenProvider ? childrenProvider() : currentChildren;

  const setMinHeight = (px: number) => {
    const next = `${Math.ceil(px)}px`;
    if (next !== lastMinHeight) {
      lastMinHeight = next;
      editable.style.minHeight = next;
    }
  };

  const setSlotY = (slot: ToroidalSlot, y: number) => {
    const rounded = Math.round(y);
    if (slot.lastY !== rounded) {
      slot.lastY = rounded;
      slot.wrapper.style.transform = `translate3d(0, ${rounded}px, 0)`;
    }
  };

  const repositionSlotsFrom = (startIndex: number) => {
    for (const s of slots) {
      if (!s.hidden && s.blockIndex >= startIndex) {
        setSlotY(s, heights.offsetOf(s.blockIndex));
      }
    }
    setMinHeight(heights.totalHeight());
  };

  const ResizeObserverCtor = (
    globalThis as { ResizeObserver?: typeof ResizeObserver }
  ).ResizeObserver;
  const resizeObserver = ResizeObserverCtor
    ? new ResizeObserverCtor((entries) => {
        let minChanged = Number.POSITIVE_INFINITY;
        for (const entry of entries) {
          const slot = wrapperToSlot.get(entry.target);
          if (!slot || slot.hidden || slot.blockIndex < 0) continue;
          const measured =
            entry.borderBoxSize?.[0]?.blockSize ??
            entry.contentRect?.height ??
            0;
          if (
            measured > 0 &&
            Math.abs(heights.getHeight(slot.blockIndex) - measured) >= 1
          ) {
            heights.setHeight(slot.blockIndex, measured);
            if (slot.blockIndex + 1 < minChanged) {
              minChanged = slot.blockIndex + 1;
            }
          }
        }
        if (minChanged < Number.POSITIVE_INFINITY) {
          repositionSlotsFrom(minChanged);
        }
      })
    : null;

  const acquireSlot = (): ToroidalSlot => {
    for (const s of slots) {
      if (s.hidden) return s;
    }
    const wrapper = doc.createElement('div');
    wrapper.setAttribute('data-virtual-slot', 'true');
    wrapper.style.position = 'absolute';
    wrapper.style.left = '0';
    wrapper.style.right = '0';
    wrapper.style.top = '0';
    editable.appendChild(wrapper);
    const slot: ToroidalSlot = {
      blockEl: null,
      blockIndex: -1,
      hidden: true,
      lastY: -1,
      wrapper,
    };
    slots.push(slot);
    wrapperToSlot.set(wrapper, slot);
    resizeObserver?.observe(wrapper);
    return slot;
  };

  const populateSlot = (
    slot: ToroidalSlot,
    blockIndex: number,
    node: Descendant
  ) => {
    const blockEl = createBlockElementFromHtml(
      doc,
      node,
      blockIndex,
      domSpec,
      widgetHooks,
      lastResolveKey,
      options?.schema
    );
    slot.wrapper.replaceChildren(blockEl);
    slot.blockEl = blockEl;
    slot.blockIndex = blockIndex;
    slot.hidden = false;
    slot.wrapper.style.display = '';
    setSlotY(slot, heights.offsetOf(blockIndex));
    blockToSlot.set(blockIndex, slot);
  };

  const hideSlot = (slot: ToroidalSlot) => {
    if (slot.blockIndex >= 0) {
      blockToSlot.delete(slot.blockIndex);
    }
    slot.blockIndex = -1;
    slot.blockEl = null;
    slot.hidden = true;
    slot.wrapper.replaceChildren();
    slot.wrapper.style.display = 'none';
  };

  const syncViewport = (scrollTop?: number) => {
    const children = getChildren();
    const total = children.length;
    if (total === 0) {
      for (const s of slots) hideSlot(s);
      setMinHeight(0);
      return;
    }

    const top = scrollTop ?? scrollEl?.scrollTop ?? 0;
    const rawVh = scrollEl?.clientHeight ?? 0;
    const vh =
      rawVh > 0 ? Math.min(rawVh, viewportHeightPx * 4) : viewportHeightPx;
    const first = Math.max(0, heights.indexAt(top) - overscan);
    const last = Math.min(total - 1, heights.indexAt(top + vh) + overscan);

    const wanted = new Set<number>();
    for (let i = first; i <= last; i += 1) wanted.add(i);
    for (const [idx, mask] of pinMasks) {
      if (mask !== 0 && idx >= 0 && idx < total) wanted.add(idx);
    }

    // Recycle out-of-range slots first (never detach wrappers from DOM)
    for (const s of slots) {
      if (!s.hidden && !wanted.has(s.blockIndex)) {
        hideSlot(s);
      }
    }

    // Mount or reposition wanted blocks
    for (const idx of wanted) {
      const existing = blockToSlot.get(idx);
      if (existing) {
        setSlotY(existing, heights.offsetOf(idx));
      } else {
        const slot = acquireSlot();
        populateSlot(slot, idx, children[idx]);
      }
    }

    setMinHeight(heights.totalHeight());
    for (const l of viewportListeners) l();
  };

  const onScroll = () => syncViewport();

  return {
    attach: (_ed, container) => {
      editable.style.position = 'relative';
      scrollEl = container ?? editable.parentElement;
      if (scrollEl) {
        scrollEl.addEventListener('scroll', onScroll, { passive: true });
      }
      syncViewport(scrollEl?.scrollTop ?? 0);
    },
    clearPins: (reason) => {
      const bit = pinBit(reason);
      for (const [idx, mask] of pinMasks) {
        const next = mask & ~bit;
        if (next === 0) pinMasks.delete(idx);
        else pinMasks.set(idx, next);
      }
    },
    destroy: () => {
      resizeObserver?.disconnect();
      if (scrollEl) {
        scrollEl.removeEventListener('scroll', onScroll);
        scrollEl = null;
      }
      viewportListeners.clear();
      blockToSlot.clear();
      wrapperToSlot.clear();
      slots.length = 0;
    },
    getBlockElement: (index) => blockToSlot.get(index)?.blockEl ?? null,
    getMountedCount: () => blockToSlot.size,
    getTotalCount: () => getChildren().length,
    isVirtualized: true,
    mountAll: (children, resolveKey) => {
      currentChildren = children;
      lastResolveKey = resolveKey;
      for (const s of slots) hideSlot(s);
      const est = new Array<number>(children.length);
      for (let i = 0; i < children.length; i += 1) {
        est[i] = estimateBlockHeight(children[i]);
      }
      heights.reset(est);
      syncViewport(scrollEl?.scrollTop ?? 0);
    },
    onViewportChange: (listener) => {
      viewportListeners.add(listener);
      return () => {
        viewportListeners.delete(listener);
      };
    },
    patchBlock: (index, node, _dirtyFlags, resolveKey) => {
      if (resolveKey) lastResolveKey = resolveKey;
      const nextHeight = estimateBlockHeight(node);
      heights.setHeight(index, nextHeight);
      const slot = blockToSlot.get(index);
      if (slot) {
        populateSlot(slot, index, node);
      }
      repositionSlotsFrom(index + 1);
    },
    pinBlock: (index, reason) => {
      pinMasks.set(index, (pinMasks.get(index) ?? 0) | pinBit(reason));
    },
    scrollTo: (scrollTop) => {
      if (scrollEl) scrollEl.scrollTop = scrollTop;
      syncViewport(scrollTop);
    },
    setChildrenProvider: (provider) => {
      childrenProvider = provider;
    },
    spliceBlocks: (index, deleteCount, inserted, resolveKey) => {
      if (resolveKey) lastResolveKey = resolveKey;
      const insertedHeights = inserted.map((n) => estimateBlockHeight(n));
      heights.splice(index, deleteCount, insertedHeights);
      for (const s of slots) hideSlot(s);
      syncViewport(scrollEl?.scrollTop ?? 0);
    },
    unpinBlock: (index, reason) => {
      const next = (pinMasks.get(index) ?? 0) & ~pinBit(reason);
      if (next === 0) pinMasks.delete(index);
      else pinMasks.set(index, next);
    },
    updateBlockHeight: (index, node) => {
      const nextHeight = estimateBlockHeight(node);
      if (Math.abs(heights.getHeight(index) - nextHeight) >= 1) {
        heights.setHeight(index, nextHeight);
        repositionSlotsFrom(index + 1);
      }
    },
  };
}
