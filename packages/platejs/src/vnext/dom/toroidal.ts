import {
  type ChunkedList,
  chunkedGet,
  type CompiledKit,
  type CompiledSchema,
  type Descendant,
  type NodeKey,
} from '../core';
import {
  estimateBlockHeight,
  getScrollAnchor,
  HeightMap,
  scrollFix,
} from './height-map';
import { createBlockElementFromHtml } from './html-render';
import { createDomReconcilerCore } from './reconciler';
import {
  type DOMSpec,
  type EditorDomElement,
  type MountedBlockSlotView,
  SLOT_DIRTY_ALL,
  type SlotPinReason,
  type WidgetHoleHooks,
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
 * Zero-detach toroidal translate3d virtualized slot pool backed by CM6-style
 * O(log N) balanced HeightMap + Pierre pre-write scroll anchor + shared in-place reconciler core.
 */
export function createToroidalSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  options?: {
    readonly kit?: () => CompiledKit;
    readonly overscan?: number;
    readonly schema?: CompiledSchema;
    readonly viewportHeightPx?: number;
  }
): MountedBlockSlotView {
  const doc = editable.ownerDocument;
  const heights = new HeightMap(256);
  const overscan = Math.max(2, options?.overscan ?? 8);
  const viewportHeightPx = options?.viewportHeightPx ?? 600;
  const core = createDomReconcilerCore(
    editable,
    domSpec,
    widgetHooks,
    () => options?.kit?.()?.schema ?? options?.schema,
    () => options?.kit?.()
  );
  const {
    activeHoles,
    clearHoles,
    emitHolesSynced,
    patchElementInPlace,
    removeHolesInSubtree,
    syncHolesInSubtree,
  } = core;

  let scrollEl: HTMLElement | null = null;
  let currentChildren: Descendant[] = [];
  let prevChildren: readonly Descendant[] = [];
  let prevChunks: ChunkedList<Descendant> | null = null;
  let childrenProvider: (() => readonly Descendant[]) | null = null;
  let blockGetter: ((index: number) => Descendant | null) | null = null;
  let blockCounter: (() => number) | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;
  let lastMinHeight = '';

  const slots: ToroidalSlot[] = [];
  const wrapperToSlot = new Map<Element, ToroidalSlot>();
  const blockToSlot = new Map<number, ToroidalSlot>();
  const pinMasks = new Map<number, number>();
  const measuredBlocks = new Set<number>();
  const viewportListeners = new Set<() => void>();

  const getTotalCount = (): number => {
    if (blockCounter) return blockCounter();
    if (prevChunks) return prevChunks.length;
    return childrenProvider
      ? childrenProvider().length
      : currentChildren.length;
  };

  const getBlockAt = (index: number): Descendant | null => {
    if (blockGetter) return blockGetter(index);
    if (prevChunks) return chunkedGet(prevChunks, index) ?? null;
    const list = childrenProvider ? childrenProvider() : currentChildren;
    return index >= 0 && index < list.length ? list[index] : null;
  };

  let spacerEl: HTMLElement | null = null;

  const setMinHeight = (px: number) => {
    const next = `${Math.ceil(px)}px`;
    if (next === lastMinHeight) return;
    lastMinHeight = next;
    // When editable itself is the scroll container (e.g. PlateView maxHeight + overflowY:auto),
    // use an inner phantom spacer so minHeight never fights maxHeight and blocks scrolling.
    if (scrollEl === editable) {
      if (editable.style.minHeight) editable.style.minHeight = '';
      if (!spacerEl) {
        spacerEl = doc.createElement('div');
        spacerEl.setAttribute('data-virtual-spacer', 'true');
        spacerEl.style.pointerEvents = 'none';
        spacerEl.style.visibility = 'hidden';
        spacerEl.style.width = '1px';
        editable.appendChild(spacerEl);
      }
      spacerEl.style.height = next;
    } else {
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
    const anchor = getScrollAnchor(scrollEl, editable);
    for (const s of slots) {
      if (!s.hidden && s.blockIndex >= startIndex) {
        setSlotY(s, heights.offsetOf(s.blockIndex));
      }
    }
    setMinHeight(heights.totalHeight());
    scrollFix(scrollEl, anchor);
  };

  const ResizeObserverCtor = (
    globalThis as { ResizeObserver?: typeof ResizeObserver }
  ).ResizeObserver;
  const resizeObserver = ResizeObserverCtor
    ? new ResizeObserverCtor((entries) => {
        const anchor = getScrollAnchor(scrollEl, editable);
        let minChanged = Number.POSITIVE_INFINITY;
        let shrunk = false;
        for (const entry of entries) {
          const slot = wrapperToSlot.get(entry.target);
          if (!slot || slot.hidden || slot.blockIndex < 0) continue;
          const measured =
            entry.borderBoxSize?.[0]?.blockSize ??
            entry.contentRect?.height ??
            0;
          if (measured > 0) {
            const prev = heights.getHeight(slot.blockIndex);
            measuredBlocks.add(slot.blockIndex);
            if (Math.abs(prev - measured) >= 1) {
              if (measured < prev) shrunk = true;
              heights.setHeight(slot.blockIndex, measured);
              if (slot.blockIndex + 1 < minChanged) {
                minChanged = slot.blockIndex + 1;
              }
            }
          }
        }
        if (minChanged < Number.POSITIVE_INFINITY) {
          for (const s of slots) {
            if (!s.hidden && s.blockIndex >= minChanged) {
              setSlotY(s, heights.offsetOf(s.blockIndex));
            }
          }
          setMinHeight(heights.totalHeight());
          // Restore scroll anchor BEFORE syncViewport() can hide offscreen slots (display: none -> top: 0)
          scrollFix(scrollEl, anchor);
          if (shrunk) {
            syncViewport();
          }
        } else if (shrunk) {
          syncViewport();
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
    if (slot.blockEl) removeHolesInSubtree(slot.blockEl, false);
    const activeKit = options?.kit?.();
    const blockEl = createBlockElementFromHtml(
      doc,
      node,
      blockIndex,
      domSpec,
      widgetHooks,
      lastResolveKey,
      activeKit?.schema ?? options?.schema,
      activeKit,
      [blockIndex]
    );
    slot.wrapper.replaceChildren(blockEl);
    slot.blockEl = blockEl;
    slot.blockIndex = blockIndex;
    slot.hidden = false;
    slot.wrapper.style.display = '';
    setSlotY(slot, heights.offsetOf(blockIndex));
    blockToSlot.set(blockIndex, slot);
    if (lastResolveKey) {
      syncHolesInSubtree(blockEl, node, lastResolveKey);
    }
  };

  const hideSlot = (slot: ToroidalSlot) => {
    if (slot.blockEl) removeHolesInSubtree(slot.blockEl, false);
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
    const total = getTotalCount();
    if (total === 0) {
      for (const s of slots) hideSlot(s);
      setMinHeight(0);
      emitHolesSynced(true);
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

    for (const s of slots) {
      if (!s.hidden && !wanted.has(s.blockIndex)) {
        hideSlot(s);
      }
    }

    for (const idx of wanted) {
      const existing = blockToSlot.get(idx);
      if (existing) {
        setSlotY(existing, heights.offsetOf(idx));
      } else {
        const block = getBlockAt(idx);
        if (block) {
          const slot = acquireSlot();
          populateSlot(slot, idx, block);
        }
      }
    }

    setMinHeight(heights.totalHeight());
    emitHolesSynced(true);
    for (const l of viewportListeners) l();
  };

  const onScroll = () => syncViewport();

  return {
    attach: (_ed, container) => {
      editable.style.position = 'relative';
      if (scrollEl) {
        scrollEl.removeEventListener('scroll', onScroll);
      }
      scrollEl = container ?? editable.parentElement;
      if (scrollEl === editable) {
        editable.style.minHeight = '';
        lastMinHeight = '';
      }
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
      clearHoles();
      for (const s of slots) {
        s.wrapper.replaceChildren();
        s.wrapper.remove();
      }
      if (spacerEl) {
        spacerEl.remove();
        spacerEl = null;
      }
      editable.style.minHeight = '';
      lastMinHeight = '';
      viewportListeners.clear();
      blockToSlot.clear();
      wrapperToSlot.clear();
      pinMasks.clear();
      measuredBlocks.clear();
      slots.length = 0;
    },
    getActiveHoles: () => activeHoles,
    getBlockElement: (index) => blockToSlot.get(index)?.blockEl ?? null,
    getMountedBlockIndices: () => blockToSlot.keys(),
    getMountedCount: () => blockToSlot.size,
    getPrevChildren: () => prevChildren,
    getPrevChunks: () => prevChunks,
    getTotalCount,
    isPinned: (index, reason) =>
      ((pinMasks.get(index) ?? 0) & pinBit(reason)) !== 0,
    isVirtualized: true,
    mountAll: (children, resolveKey, chunks) => {
      currentChildren = chunks ? [] : children.slice();
      prevChildren = chunks ? [] : children;
      prevChunks = chunks ?? null;
      lastResolveKey = resolveKey;
      pinMasks.clear();
      measuredBlocks.clear();
      for (const s of slots) hideSlot(s);
      const count = chunks ? chunks.length : children.length;
      const est = new Array<number>(count);
      for (let i = 0; i < count; i += 1) {
        const b = chunks ? chunkedGet(chunks, i) : children[i];
        est[i] = b ? estimateBlockHeight(b) : 32;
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
    patchBlock: (index, node, dirtyFlags, resolveKey) => {
      const flags = dirtyFlags ?? SLOT_DIRTY_ALL;
      if (resolveKey) lastResolveKey = resolveKey;
      if (
        !childrenProvider &&
        !blockGetter &&
        index >= 0 &&
        index < currentChildren.length
      ) {
        currentChildren[index] = node;
      }
      let heightChanged = false;
      if (!measuredBlocks.has(index)) {
        const prevHeight = heights.getHeight(index);
        const nextHeight = estimateBlockHeight(node);
        if (Math.abs(prevHeight - nextHeight) >= 1) {
          heights.setHeight(index, nextHeight);
          heightChanged = true;
        }
      }
      const slot = blockToSlot.get(index);
      if (slot && slot.blockEl) {
        const rk = resolveKey ?? lastResolveKey ?? (() => 0 as NodeKey);
        const nextEl = patchElementInPlace(
          slot.blockEl,
          slot.blockEl.__edNode,
          node,
          [index],
          rk,
          undefined,
          (flags & SLOT_DIRTY_ALL) !== 0,
          true
        );
        slot.blockEl = nextEl;
        nextEl.__edBlockIdx = index;
      } else if (slot) {
        populateSlot(slot, index, node);
      }
      if (heightChanged) {
        repositionSlotsFrom(index + 1);
      }
      emitHolesSynced();
    },
    pinBlock: (index, reason) => {
      pinMasks.set(index, (pinMasks.get(index) ?? 0) | pinBit(reason));
    },
    scrollTo: (scrollTop) => {
      if (scrollEl) scrollEl.scrollTop = scrollTop;
      syncViewport(scrollTop);
    },
    setBlockAccess: (getBlock, getCount) => {
      blockGetter = getBlock;
      blockCounter = getCount;
    },
    setChildrenProvider: (provider) => {
      childrenProvider = provider;
    },
    setPrevSnapshot: (children, chunks) => {
      if (children) prevChildren = children;
      prevChunks = chunks;
    },
    spliceBlocks: (index, deleteCount, inserted, resolveKey) => {
      if (resolveKey) lastResolveKey = resolveKey;
      if (!childrenProvider && !blockGetter) {
        currentChildren.splice(index, deleteCount, ...inserted);
      }
      const delta = inserted.length - deleteCount;
      const insertedHeights = inserted.map((n) => estimateBlockHeight(n));
      heights.splice(index, deleteCount, insertedHeights);

      const nextPins = new Map<number, number>();
      for (const [idx, mask] of pinMasks) {
        if (idx < index) nextPins.set(idx, mask);
        else if (idx >= index + deleteCount) nextPins.set(idx + delta, mask);
      }
      pinMasks.clear();
      for (const [idx, mask] of nextPins) pinMasks.set(idx, mask);

      const nextMeasured = new Set<number>();
      for (const idx of measuredBlocks) {
        if (idx < index) nextMeasured.add(idx);
        else if (idx >= index + deleteCount) nextMeasured.add(idx + delta);
      }
      measuredBlocks.clear();
      for (const idx of nextMeasured) measuredBlocks.add(idx);

      const toKeep: ToroidalSlot[] = [];
      for (const s of slots) {
        if (s.hidden) continue;
        if (s.blockIndex < index) {
          toKeep.push(s);
        } else if (s.blockIndex >= index + deleteCount) {
          s.blockIndex += delta;
          if (s.blockEl) s.blockEl.__edBlockIdx = s.blockIndex;
          toKeep.push(s);
        } else {
          hideSlot(s);
        }
      }
      blockToSlot.clear();
      for (const s of toKeep) {
        blockToSlot.set(s.blockIndex, s);
      }
      syncViewport(scrollEl?.scrollTop ?? 0);
    },
    unpinBlock: (index, reason) => {
      const next = (pinMasks.get(index) ?? 0) & ~pinBit(reason);
      if (next === 0) pinMasks.delete(index);
      else pinMasks.set(index, next);
    },
    updateBlockHeight: (index, node) => {
      if (measuredBlocks.has(index)) return;
      heights.setHeight(index, estimateBlockHeight(node));
    },
  };
}
