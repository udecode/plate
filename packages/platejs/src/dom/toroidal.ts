import {
  type ChunkedList,
  chunkedGet,
  type CompiledKit,
  type CompiledSchema,
  type Descendant,
  isElementNode,
  type NodeKey,
} from '../core';
import { createBlockElement } from './create-dom';
import {
  estimateBlockHeight,
  getScrollAnchor,
  HeightMap,
  scrollFix,
} from './height-map';
import { observePrintMedia } from './observer';
import {
  createDomReconcilerCore,
  createSlotPinRegistry,
  ensureMixedEmptyTextSpacers,
} from './reconciler';
import { createDomScheduler } from './scheduler';
import { clearDOMSelection, getSelectionForEditable } from './selection-writes';
import {
  type DOMSpec,
  type EditorDomElement,
  type MountedBlockSlotView,
  SLOT_DIRTY_ALL,
  type WidgetHoleHooks,
} from './types';

interface ToroidalSlot {
  blockEl: EditorDomElement | null;
  blockIndex: number;
  hidden: boolean;
  lastY: number;
  readonly wrapper: HTMLDivElement;
}

/**
 * Zero-detach toroidal translate3d virtualized slot pool backed by CM6-style
 * O(log N) balanced HeightMap + Pierre pre-write scroll anchor + shared in-place reconciler core.
 */
export function createToroidalSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  options?: {
    readonly editor?: import('../core').Editor;
    readonly estimatedBlockSize?: number;
    readonly isReadOnly?: () => boolean;
    readonly kit?: () => CompiledKit;
    readonly overscan?: number;
    readonly schema?: CompiledSchema;
    readonly viewportHeightPx?: number;
  }
): MountedBlockSlotView {
  const doc = editable.ownerDocument;
  const heights = new HeightMap(256);
  const overscan = Math.max(0, options?.overscan ?? 8);
  const defaultEstimatedHeight =
    typeof options?.estimatedBlockSize === 'number' &&
    options.estimatedBlockSize > 0
      ? options.estimatedBlockSize
      : undefined;
  const estimateHeight = (node: Descendant | null): number =>
    defaultEstimatedHeight ?? (node ? estimateBlockHeight(node) : 32);
  const viewportHeightPx = options?.viewportHeightPx ?? 600;
  const isReadOnly = options?.isReadOnly ?? (() => false);
  const core = createDomReconcilerCore(
    editable,
    domSpec,
    widgetHooks,
    () => options?.kit?.()?.schema ?? options?.schema,
    () => options?.kit?.(),
    isReadOnly,
    options?.editor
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
  let windowListenersBound = false;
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
  const pins = createSlotPinRegistry();
  const pinMasks = pins.masks;
  const measuredBlocks = new Set<number>();
  const measuredHeightByType = new Map<string, number>();
  const estimateNodeHeight = (node: Descendant): number => {
    const est = estimateBlockHeight(node);
    if (est <= 40 && isElementNode(node)) {
      const measured = measuredHeightByType.get(node.type);
      if (measured !== undefined) return measured;
    }
    return est;
  };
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
  let topBoundaryEl: HTMLElement | null = null;
  let bottomBoundaryEl: HTMLElement | null = null;
  let lastViewportFirst = 0;
  let lastViewportLast = -1;

  const syncSlotElementAttrs = (el: EditorDomElement, blockIndex: number) => {
    if (el.getAttribute('data-virtual-slot') !== 'true') {
      el.setAttribute('data-virtual-slot', 'true');
    }
    if (el.getAttribute('data-editor-node') !== 'element') {
      el.setAttribute('data-editor-node', 'element');
    }
    const idxStr = String(blockIndex);
    if (el.getAttribute('data-index') !== idxStr) {
      el.setAttribute('data-index', idxStr);
    }
  };

  const createBoundaryEl = (edge: 'bottom' | 'top'): HTMLElement => {
    const el = doc.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('contenteditable', 'false');
    el.setAttribute('data-editor-viewport-boundary', 'true');
    el.setAttribute('data-editor-viewport-boundary-edge', edge);
    el.setAttribute('data-editor-viewport-spacer', 'true');
    el.setAttribute('data-virtual-spacer', 'true');
    el.setAttribute('data-editor-root-chrome-ignore', 'true');
    el.style.cssText =
      'position:absolute;left:0;right:0;top:0;height:0;transform:translate3d(0,0px,0);pointer-events:none;visibility:hidden;';
    return el;
  };

  let lastTopHeight = -1;
  let lastBottomY = -1;
  let lastBottomHeight = -1;

  const syncViewportBoundaries = (
    first: number,
    last: number,
    total: number,
    allowDomInsert = true
  ) => {
    lastViewportFirst = first;
    lastViewportLast = last;
    const hasTop = total > 0 && first > 0;
    if (hasTop) {
      if (!topBoundaryEl) {
        if (!allowDomInsert) return;
        topBoundaryEl = createBoundaryEl('top');
        lastTopHeight = -1;
      }
      const topHeight = heights.offsetOf(first);
      if (topHeight !== lastTopHeight) {
        lastTopHeight = topHeight;
        topBoundaryEl.style.height = `${topHeight}px`;
      }
      if (allowDomInsert && editable.firstChild !== topBoundaryEl) {
        editable.prepend(topBoundaryEl);
      }
    } else if (topBoundaryEl && allowDomInsert) {
      topBoundaryEl.remove();
      lastTopHeight = -1;
    }

    const hasBottom = total > 0 && last < total - 1;
    if (hasBottom) {
      if (!bottomBoundaryEl) {
        if (!allowDomInsert) return;
        bottomBoundaryEl = createBoundaryEl('bottom');
        lastBottomY = -1;
        lastBottomHeight = -1;
      }
      const bottomY = heights.offsetOf(last + 1);
      const bottomHeight = Math.max(0, heights.totalHeight() - bottomY);
      if (bottomY !== lastBottomY || bottomHeight !== lastBottomHeight) {
        lastBottomY = bottomY;
        lastBottomHeight = bottomHeight;
        bottomBoundaryEl.style.cssText = `position:absolute;left:0;right:0;top:0;height:${bottomHeight}px;transform:translate3d(0,${bottomY}px,0);pointer-events:none;visibility:hidden;`;
      }
      if (allowDomInsert) {
        const beforeSpacer =
          spacerEl && spacerEl.parentNode === editable ? spacerEl : null;
        if (
          !bottomBoundaryEl.isConnected ||
          bottomBoundaryEl.parentNode !== editable ||
          bottomBoundaryEl.nextSibling !== beforeSpacer
        ) {
          if (beforeSpacer) beforeSpacer.before(bottomBoundaryEl);
          else editable.append(bottomBoundaryEl);
        }
      }
    } else if (bottomBoundaryEl && allowDomInsert) {
      bottomBoundaryEl.remove();
      lastBottomY = -1;
      lastBottomHeight = -1;
    }
  };

  const setMinHeight = (px: number, allowDomInsert = true) => {
    const next = `${Math.ceil(px)}px`;
    const spacerDetached = Boolean(spacerEl && !spacerEl.isConnected);
    if (next === lastMinHeight && !spacerDetached) return;
    lastMinHeight = next;
    // When editable itself is the scroll container (e.g. PlateView maxHeight + overflowY:auto),
    // use an inner phantom spacer so minHeight never fights maxHeight and blocks scrolling.
    if (scrollEl === editable) {
      if (editable.style.minHeight) editable.style.minHeight = '';
      if (!spacerEl) {
        if (!allowDomInsert) return;
        spacerEl = doc.createElement('div');
        spacerEl.setAttribute('data-virtual-spacer', 'true');
        spacerEl.setAttribute('data-editor-root-chrome-ignore', 'true');
        spacerEl.style.pointerEvents = 'none';
        spacerEl.style.visibility = 'hidden';
        spacerEl.style.width = '1px';
      }
      if (
        allowDomInsert &&
        (!spacerEl.isConnected || spacerEl.parentNode !== editable)
      ) {
        editable.appendChild(spacerEl);
      }
      spacerEl.style.height = next;
    } else {
      editable.style.minHeight = next;
    }
  };

  const applySlotPosition = (el: HTMLElement, y: number) => {
    el.style.position = 'absolute';
    el.style.left = '0';
    el.style.right = '0';
    el.style.top = '0';
    el.style.marginTop = '0';
    el.style.marginBottom = '0';
    el.style.transform = `translate3d(0, ${y}px, 0)`;
  };

  const setSlotY = (slot: ToroidalSlot, y: number) => {
    if (slot.lastY !== y) {
      slot.lastY = y;
      if (slot.blockEl) {
        applySlotPosition(slot.blockEl, y);
      }
    }
  };

  const isWindowScrollMode = (): boolean => {
    if (scrollEl && scrollEl !== editable) return false;
    const win = doc.defaultView;
    if (!win || typeof win.getComputedStyle !== 'function') {
      return scrollEl === null;
    }
    const ov = win.getComputedStyle(editable).overflowY;
    return ov === 'visible' || ov === 'clip' || scrollEl === null;
  };

  const getViewportMetrics = (): {
    readonly scrollTop: number;
    readonly viewportHeight: number;
  } => {
    if (isWindowScrollMode()) {
      const win = doc.defaultView;
      const top = Math.max(0, -(editable.getBoundingClientRect?.().top ?? 0));
      const vh =
        win && win.innerHeight > 0 ? win.innerHeight : viewportHeightPx;
      return { scrollTop: top, viewportHeight: vh };
    }
    const rawVh = scrollEl?.clientHeight ?? 0;
    const win = doc.defaultView;
    const maxVh =
      options?.viewportHeightPx !== undefined
        ? viewportHeightPx
        : win && win.innerHeight > 0
          ? win.innerHeight
          : viewportHeightPx;
    const vh = rawVh > 0 ? Math.min(rawVh, maxVh) : maxVh;
    return { scrollTop: scrollEl?.scrollTop ?? 0, viewportHeight: vh };
  };

  const repositionSlotsFrom = (
    startIndex: number,
    existingAnchor?: ReturnType<typeof getScrollAnchor>,
    skipScrollFix = false,
    allowDomInsert = true
  ) => {
    const anchor = skipScrollFix
      ? null
      : (existingAnchor ?? getScrollAnchor(scrollEl, editable));
    for (const s of slots) {
      if (!s.hidden && s.blockIndex >= startIndex) {
        setSlotY(s, heights.offsetOf(s.blockIndex));
      }
    }
    syncViewportBoundaries(
      lastViewportFirst,
      lastViewportLast,
      getTotalCount(),
      allowDomInsert
    );
    setMinHeight(heights.totalHeight(), allowDomInsert);
    if (!skipScrollFix) {
      scrollFix(scrollEl, anchor);
    }
  };

  let hasResizeObserverMeasured = false;
  let lastFlush = 0;
  let pendingResize = false;
  let printing = false;
  let stopPrintMedia: (() => void) | null = null;
  const scheduler = createDomScheduler(doc);
  const pendingResizeEntries = new Map<
    Element,
    readonly [number, ToroidalSlot]
  >();

  const scheduleResizeFlush = (
    readBatch: () => ReadonlyArray<readonly [Element, number, ToroidalSlot]>,
    key: string
  ) => {
    scheduler.requestMeasure({
      key,
      read: () => {
        if (!pendingResize && key === 'toroidal:resize') return null;
        pendingResize = false;
        const flushGen = lastFlush;
        const batch = readBatch();
        if (!batch.length) return null;
        const useWinScroll = isWindowScrollMode();
        const curTop = getViewportMetrics().scrollTop;
        const changed: Array<{
          readonly measured: number;
          readonly prev: number;
          readonly prevOffset: number;
          readonly slot: ToroidalSlot;
        }> = [];
        const changedEls = new Set<Element>();
        let minChanged = Number.POSITIVE_INFINITY;
        let maxResizedAboveIdx = -1;
        let aboveDelta = 0;

        for (const [target, measured, slot] of batch) {
          if (
            slot.hidden ||
            slot.blockIndex < 0 ||
            slot.blockEl !== target ||
            measured <= 0
          ) {
            continue;
          }
          hasResizeObserverMeasured = true;
          const prev = heights.getHeight(slot.blockIndex);
          measuredBlocks.add(slot.blockIndex);
          const blockNode = slot.blockEl?.__edNode;
          if (
            blockNode &&
            isElementNode(blockNode) &&
            estimateBlockHeight(blockNode) <= 40
          ) {
            measuredHeightByType.set(blockNode.type, measured);
          }
          if (Math.abs(prev - measured) >= 0.05) {
            const prevOffset = heights.offsetOf(slot.blockIndex);
            changed.push({ measured, prev, prevOffset, slot });
            changedEls.add(target);
            if (slot.blockIndex + 1 < minChanged) {
              minChanged = slot.blockIndex + 1;
            }
            if (curTop > 0 && prevOffset < curTop) {
              if (slot.blockIndex > maxResizedAboveIdx) {
                maxResizedAboveIdx = slot.blockIndex;
              }
              if (
                prevOffset + prev <= curTop + 2 ||
                (measured < prev && prevOffset + measured <= curTop)
              ) {
                aboveDelta += measured - prev;
              }
            }
          }
        }
        if (!changed.length) return null;
        const anchor = useWinScroll
          ? null
          : getScrollAnchor(
              scrollEl,
              editable,
              changedEls,
              maxResizedAboveIdx >= 0 ? maxResizedAboveIdx + 1 : 0
            );
        return {
          aboveDelta,
          anchor,
          changed,
          flushGen,
          minChanged,
          useWinScroll,
        };
      },
      write: (measured) => {
        if (!measured || measured.flushGen !== lastFlush) return;
        const { aboveDelta, anchor, changed, minChanged, useWinScroll } =
          measured;
        for (const item of changed) {
          heights.setHeight(item.slot.blockIndex, item.measured);
        }
        if (minChanged < Number.POSITIVE_INFINITY) {
          repositionSlotsFrom(minChanged, anchor, !anchor, false);
        }
        if (!anchor && aboveDelta !== 0) {
          if (useWinScroll) {
            doc.defaultView?.scrollBy?.({
              behavior: 'instant' as ScrollBehavior,
              top: aboveDelta,
            });
          } else if (scrollEl) {
            if (typeof scrollEl.scrollBy === 'function') {
              scrollEl.scrollBy({
                behavior: 'instant' as ScrollBehavior,
                top: aboveDelta,
              });
            } else {
              scrollEl.scrollTop += aboveDelta;
            }
          }
        }
        syncViewport();
      },
    });
  };

  scheduler.onFontsReady(() => {
    scheduleResizeFlush(() => {
      const batch: Array<readonly [Element, number, ToroidalSlot]> = [];
      for (const s of slots) {
        if (s.hidden || s.blockIndex < 0 || !s.blockEl?.isConnected) continue;
        const rect = s.blockEl.getBoundingClientRect?.();
        if (rect && rect.height > 0) batch.push([s.blockEl, rect.height, s]);
      }
      return batch;
    }, 'toroidal:fonts');
  });

  const ResizeObserverCtor = (
    globalThis as { ResizeObserver?: typeof ResizeObserver }
  ).ResizeObserver;
  const resizeObserver = ResizeObserverCtor
    ? new ResizeObserverCtor((entries) => {
        let queued = false;
        for (const entry of entries) {
          const slot = wrapperToSlot.get(entry.target);
          if (!slot || slot.hidden || slot.blockIndex < 0) continue;
          const rawHeight =
            entry.borderBoxSize?.[0]?.blockSize ??
            entry.contentRect?.height ??
            0;
          if (rawHeight > 0) {
            pendingResizeEntries.set(entry.target, [rawHeight, slot]);
            queued = true;
          }
        }
        if (queued) {
          pendingResize = true;
          scheduleResizeFlush(() => {
            const batch: Array<readonly [Element, number, ToroidalSlot]> = [];
            for (const [el, [h, slot]] of pendingResizeEntries) {
              batch.push([el, h, slot]);
            }
            pendingResizeEntries.clear();
            return batch;
          }, 'toroidal:resize');
        }
      })
    : null;

  const acquireSlot = (): ToroidalSlot => {
    for (const s of slots) {
      if (s.hidden) return s;
    }
    const wrapper = doc.createElement('div');
    const slot: ToroidalSlot = {
      blockEl: null,
      blockIndex: -1,
      hidden: true,
      lastY: -1,
      wrapper,
    };
    slots.push(slot);
    return slot;
  };

  const prepareSlot = (
    slot: ToroidalSlot,
    blockIndex: number,
    node: Descendant
  ): EditorDomElement => {
    if (slot.blockEl) {
      resizeObserver?.unobserve(slot.blockEl);
      wrapperToSlot.delete(slot.blockEl);
      removeHolesInSubtree(slot.blockEl, false);
      slot.blockEl.remove();
    }
    const activeKit = options?.kit?.();
    const blockEl = createBlockElement(
      doc,
      node,
      blockIndex,
      domSpec,
      widgetHooks,
      lastResolveKey,
      activeKit?.schema ?? options?.schema,
      activeKit,
      [blockIndex],
      isReadOnly(),
      false,
      options?.editor
    );
    syncSlotElementAttrs(blockEl, blockIndex);
    ensureMixedEmptyTextSpacers(blockEl, node, lastResolveKey);
    const y = heights.offsetOf(blockIndex);
    applySlotPosition(blockEl, y);
    slot.blockEl = blockEl;
    slot.blockIndex = blockIndex;
    slot.hidden = false;
    slot.lastY = y;
    wrapperToSlot.set(blockEl, slot);
    blockToSlot.set(blockIndex, slot);
    return blockEl;
  };

  const findNextSlotSibling = (blockIndex: number): Node | null => {
    let nextSibling: Node | null = null;
    let smallestGreaterIdx = Number.POSITIVE_INFINITY;
    for (const [idx, s] of blockToSlot) {
      if (
        idx > blockIndex &&
        idx < smallestGreaterIdx &&
        s.blockEl &&
        s.blockEl.parentNode === editable
      ) {
        smallestGreaterIdx = idx;
        nextSibling = s.blockEl;
      }
    }
    if (!nextSibling) {
      if (bottomBoundaryEl && bottomBoundaryEl.parentNode === editable) {
        nextSibling = bottomBoundaryEl;
      } else if (spacerEl && spacerEl.parentNode === editable) {
        nextSibling = spacerEl;
      }
    }
    return nextSibling;
  };

  const populateSlot = (
    slot: ToroidalSlot,
    blockIndex: number,
    node: Descendant
  ) => {
    const blockEl = prepareSlot(slot, blockIndex, node);
    const nextSibling = findNextSlotSibling(blockIndex);
    if (nextSibling && nextSibling.parentNode) {
      nextSibling.parentNode.insertBefore(blockEl, nextSibling);
    } else editable.append(blockEl);
    resizeObserver?.observe(blockEl, { box: 'border-box' });
    if (lastResolveKey) {
      syncHolesInSubtree(blockEl, node, lastResolveKey);
    }
  };

  let virtualHideSuppressTimer: ReturnType<typeof setTimeout> | null = null;

  const hideSlot = (slot: ToroidalSlot) => {
    if (slot.blockEl) {
      resizeObserver?.unobserve(slot.blockEl);
      wrapperToSlot.delete(slot.blockEl);
      removeHolesInSubtree(slot.blockEl, false);
      const domSel = getSelectionForEditable(editable);
      const holdsSelection = Boolean(
        domSel &&
        ((domSel.anchorNode && slot.blockEl.contains(domSel.anchorNode)) ||
          (domSel.focusNode && slot.blockEl.contains(domSel.focusNode)))
      );
      if (holdsSelection) {
        (
          editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
        ).__edVirtualHideSuppress = true;
        if (virtualHideSuppressTimer !== null) {
          clearTimeout(virtualHideSuppressTimer);
        }
        try {
          clearDOMSelection(domSel);
        } catch {
          // Ignore selection clear failures in detached documents.
        }
        slot.blockEl.remove();
        virtualHideSuppressTimer = setTimeout(() => {
          virtualHideSuppressTimer = null;
          (
            editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
          ).__edVirtualHideSuppress = false;
        }, 0);
      } else {
        slot.blockEl.remove();
      }
    }
    if (slot.blockIndex >= 0) {
      blockToSlot.delete(slot.blockIndex);
    }
    slot.blockIndex = -1;
    slot.blockEl = null;
    slot.hidden = true;
    slot.lastY = -1;
  };

  const syncViewport = (scrollTop?: number) => {
    lastFlush += 1;
    const total = getTotalCount();
    if (total === 0) {
      scheduler.runUpdate(() => {
        for (const s of slots) hideSlot(s);
        syncViewportBoundaries(0, -1, 0);
        setMinHeight(0);
      });
      emitHolesSynced(true);
      return;
    }

    const metrics = getViewportMetrics();
    const top = scrollTop ?? metrics.scrollTop;
    const vh = metrics.viewportHeight;
    let first = printing ? 0 : Math.max(0, heights.indexAt(top) - overscan);
    let last = printing
      ? total - 1
      : Math.min(total - 1, heights.indexAt(top + vh) + overscan);

    // Keep already-mounted blocks within a small hysteresis band around the
    // overscan edges so ResizeObserver height settlement does not churn out
    // blocks that landed just inside the initial scroll window.
    const evictionHysteresis =
      overscan > 0 ? Math.min(4, Math.max(2, Math.floor(overscan / 2))) : 0;
    if (evictionHysteresis > 0) {
      const keepMin = Math.max(0, first - evictionHysteresis);
      const keepMax = Math.min(total - 1, last + evictionHysteresis);
      for (const s of slots) {
        if (s.hidden || s.blockIndex < 0 || s.blockIndex >= total) continue;
        if (s.blockIndex >= keepMin && s.blockIndex < first) {
          first = s.blockIndex;
        }
        if (s.blockIndex <= keepMax && s.blockIndex > last) {
          last = s.blockIndex;
        }
      }
    }

    const wanted = new Set<number>();
    for (let i = first; i <= last; i += 1) wanted.add(i);
    for (const [idx, mask] of pinMasks) {
      if (mask !== 0 && idx >= 0 && idx < total) wanted.add(idx);
    }

    // A nested editor owns its selection independently of the outer view's pins.
    const active = doc.activeElement;
    for (const s of slots) {
      if (s.hidden || wanted.has(s.blockIndex)) continue;
      if (s.blockIndex < total && active && s.blockEl?.contains(active)) {
        wanted.add(s.blockIndex);
      } else {
        hideSlot(s);
      }
    }

    const pendingInserts: Array<{
      readonly blockEl: EditorDomElement;
      readonly blockIndex: number;
      readonly node: Descendant;
    }> = [];
    for (const idx of wanted) {
      const existing = blockToSlot.get(idx);
      if (existing) {
        setSlotY(existing, heights.offsetOf(idx));
      } else {
        const block = getBlockAt(idx);
        if (block) {
          const slot = acquireSlot();
          pendingInserts.push({
            blockEl: prepareSlot(slot, idx, block),
            blockIndex: idx,
            node: block,
          });
        }
      }
    }
    if (pendingInserts.length > 0) {
      let groupStart = 0;
      while (groupStart < pendingInserts.length) {
        const anchor = findNextSlotSibling(
          pendingInserts[groupStart].blockIndex
        );
        let groupEnd = groupStart + 1;
        while (
          groupEnd < pendingInserts.length &&
          findNextSlotSibling(pendingInserts[groupEnd].blockIndex) === anchor
        ) {
          groupEnd += 1;
        }
        if (groupEnd - groupStart === 1) {
          const el = pendingInserts[groupStart].blockEl;
          if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(el, anchor);
          } else editable.append(el);
        } else {
          const frag = doc.createDocumentFragment();
          for (let i = groupStart; i < groupEnd; i += 1) {
            frag.append(pendingInserts[i].blockEl);
          }
          if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(frag, anchor);
          } else editable.append(frag);
        }
        groupStart = groupEnd;
      }
      for (const item of pendingInserts) {
        resizeObserver?.observe(item.blockEl, { box: 'border-box' });
        if (lastResolveKey) {
          syncHolesInSubtree(item.blockEl, item.node, lastResolveKey);
        }
      }
    }

    syncViewportBoundaries(first, last, total);
    setMinHeight(heights.totalHeight());
    emitHolesSynced(true);
    for (const l of viewportListeners) l();
  };

  const onScroll = () => syncViewport();
  const onWindowScroll = () => {
    if (isWindowScrollMode()) syncViewport();
  };
  const onWindowResize = () => {
    syncViewport();
  };
  const unbindWindowListeners = () => {
    if (!windowListenersBound) return;
    const win = doc.defaultView;
    if (win) {
      win.removeEventListener('scroll', onWindowScroll);
      win.removeEventListener('resize', onWindowResize);
    }
    windowListenersBound = false;
  };
  const bindWindowListeners = () => {
    if (windowListenersBound) return;
    const win = doc.defaultView;
    if (!win) return;
    win.addEventListener('scroll', onWindowScroll, { passive: true });
    win.addEventListener('resize', onWindowResize, { passive: true });
    windowListenersBound = true;
  };

  const view: MountedBlockSlotView & {
    readonly getBlockOffset: (index: number) => {
      readonly height: number;
      readonly offset: number;
    };
    readonly getScrollContainer: () => HTMLElement | null;
    readonly getViewportMetrics: () => {
      readonly scrollTop: number;
      readonly viewportHeight: number;
    };
  } = {
    attach: (_ed, container) => {
      editable.style.position = 'relative';
      if (scrollEl) {
        scrollEl.removeEventListener('scroll', onScroll);
      }
      unbindWindowListeners();
      if (container !== undefined && container !== null) {
        scrollEl = container;
      } else {
        const win = doc.defaultView;
        const edOv = win?.getComputedStyle?.(editable)?.overflowY;
        const parent = editable.parentElement;
        const parentOv =
          parent && win?.getComputedStyle
            ? win.getComputedStyle(parent).overflowY
            : undefined;
        const parentScrolls =
          parentOv === 'auto' ||
          parentOv === 'scroll' ||
          parentOv === 'overlay';
        scrollEl = edOv === 'visible' && !parentScrolls ? null : parent;
      }
      if (scrollEl === editable) {
        editable.style.minHeight = '';
        lastMinHeight = '';
      }
      if (scrollEl) {
        scrollEl.addEventListener('scroll', onScroll, { passive: true });
      }
      if (scrollEl === null || scrollEl === editable) {
        bindWindowListeners();
      }
      stopPrintMedia?.();
      stopPrintMedia = observePrintMedia(doc.defaultView, (next) => {
        if (printing === next) return;
        printing = next;
        syncViewport();
      });
      syncViewport();
    },
    clearPins: pins.clearPins,
    destroy: () => {
      if (virtualHideSuppressTimer !== null) {
        clearTimeout(virtualHideSuppressTimer);
        virtualHideSuppressTimer = null;
      }
      (
        editable as HTMLElement & { __edVirtualHideSuppress?: boolean }
      ).__edVirtualHideSuppress = false;
      stopPrintMedia?.();
      stopPrintMedia = null;
      scheduler.destroy();
      pendingResize = false;
      pendingResizeEntries.clear();
      resizeObserver?.disconnect();
      unbindWindowListeners();
      if (scrollEl) {
        scrollEl.removeEventListener('scroll', onScroll);
        scrollEl = null;
      }
      clearHoles();
      for (const s of slots) {
        if (s.blockEl) {
          s.blockEl.remove();
          s.blockEl = null;
        }
      }
      if (spacerEl) {
        spacerEl.remove();
        spacerEl = null;
      }
      if (topBoundaryEl) {
        topBoundaryEl.remove();
        topBoundaryEl = null;
      }
      if (bottomBoundaryEl) {
        bottomBoundaryEl.remove();
        bottomBoundaryEl = null;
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
    getBlockOffset: (index) => ({
      height: heights.getHeight(index),
      offset: heights.offsetOf(index),
    }),
    getMountedBlockIndices: () => blockToSlot.keys(),
    getMountedCount: () => blockToSlot.size,
    getPrevChildren: () => prevChildren,
    getPrevChunks: () => prevChunks,
    getScrollContainer: () => (isWindowScrollMode() ? null : scrollEl),
    getTotalCount,
    getViewportMetrics,
    isPinned: pins.isPinned,
    isVirtualized: true,
    mountAll: (children, resolveKey, chunks) => {
      currentChildren = chunks ? [] : children.slice();
      prevChildren = chunks ? [] : children;
      prevChunks = chunks ?? null;
      lastResolveKey = resolveKey;
      pinMasks.clear();
      measuredBlocks.clear();
      pendingResize = false;
      for (const s of slots) hideSlot(s);
      // Clear stale static children left behind by SSR or print-media static flow recovery.
      editable.replaceChildren();
      spacerEl = null;
      topBoundaryEl = null;
      bottomBoundaryEl = null;
      lastTopHeight = -1;
      lastBottomY = -1;
      lastBottomHeight = -1;
      lastMinHeight = '';
      lastFlush += 1;
      const count = chunks ? chunks.length : children.length;
      const est = new Array<number>(count);
      for (let i = 0; i < count; i += 1) {
        const b = chunks ? chunkedGet(chunks, i) : children[i];
        est[i] = estimateHeight(b ?? null);
      }
      heights.reset(est);
      syncViewport();
    },
    onViewportChange: (listener) => {
      viewportListeners.add(listener);
      return () => {
        viewportListeners.delete(listener);
      };
    },
    patchBlock: (index, node, dirtyFlags, resolveKey) => {
      lastFlush += 1;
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
      const slot = blockToSlot.get(index);
      let heightChanged = false;
      const liveResizeObserver = Boolean(
        resizeObserver && hasResizeObserverMeasured && editable.isConnected
      );
      if (
        !measuredBlocks.has(index) &&
        (!slot?.blockEl || !liveResizeObserver)
      ) {
        const prevHeight = heights.getHeight(index);
        const nextHeight = estimateNodeHeight(node);
        if (Math.abs(prevHeight - nextHeight) >= 1) {
          heights.setHeight(index, nextHeight);
          heightChanged = true;
        }
      }
      if (slot && slot.blockEl) {
        const rk =
          resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey);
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
        if (nextEl !== slot.blockEl) {
          resizeObserver?.unobserve(slot.blockEl);
          wrapperToSlot.delete(slot.blockEl);
          syncSlotElementAttrs(nextEl, index);
          applySlotPosition(
            nextEl,
            slot.lastY >= 0 ? slot.lastY : heights.offsetOf(index)
          );
          wrapperToSlot.set(nextEl, slot);
          resizeObserver?.observe(nextEl, { box: 'border-box' });
        } else {
          syncSlotElementAttrs(nextEl, index);
        }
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
      pins.pinBlock(index, reason);
      if (index >= 0 && index < getTotalCount() && !blockToSlot.has(index)) {
        syncViewport();
      }
    },
    runUpdate: (fn) => scheduler.runUpdate(fn),
    scrollTo: (scrollTop) => {
      if (isWindowScrollMode()) {
        const win = doc.defaultView;
        if (win) {
          const editablePageTop =
            (editable.getBoundingClientRect?.().top ?? 0) + win.scrollY;
          win.scrollTo({
            behavior: 'instant' as ScrollBehavior,
            top: Math.max(0, editablePageTop + scrollTop),
          });
        }
      } else if (scrollEl) {
        scrollEl.scrollTop = scrollTop;
      }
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
      lastFlush += 1;
      if (resolveKey) lastResolveKey = resolveKey;
      if (!childrenProvider && !blockGetter) {
        currentChildren.splice(index, deleteCount, ...inserted);
      }
      const delta = inserted.length - deleteCount;
      const existingHeadSlot =
        deleteCount >= 1 && inserted.length >= 1
          ? blockToSlot.get(index)
          : undefined;
      const canPatchHeadInPlace = Boolean(
        existingHeadSlot &&
        !existingHeadSlot.hidden &&
        existingHeadSlot.blockEl &&
        existingHeadSlot.blockEl.__edNode &&
        isElementNode(existingHeadSlot.blockEl.__edNode) &&
        isElementNode(inserted[0]) &&
        existingHeadSlot.blockEl.__edNode.type === inserted[0].type
      );
      const prevHeadHeight =
        canPatchHeadInPlace && measuredBlocks.has(index)
          ? heights.getHeight(index)
          : undefined;
      const insertedHeights = inserted.map((n, i) =>
        i === 0 && prevHeadHeight !== undefined
          ? prevHeadHeight
          : estimateNodeHeight(n)
      );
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
        else if (idx === index && canPatchHeadInPlace) nextMeasured.add(index);
        else if (idx >= index + deleteCount) nextMeasured.add(idx + delta);
      }
      measuredBlocks.clear();
      for (const idx of nextMeasured) measuredBlocks.add(idx);

      const toKeep: ToroidalSlot[] = [];
      for (const s of slots) {
        if (s.hidden) continue;
        if (s.blockIndex < index) {
          toKeep.push(s);
        } else if (s === existingHeadSlot && canPatchHeadInPlace && s.blockEl) {
          const rk =
            resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey);
          const nextEl = patchElementInPlace(
            s.blockEl,
            s.blockEl.__edNode,
            inserted[0],
            [index],
            rk,
            undefined,
            false,
            true
          );
          if (nextEl !== s.blockEl) {
            resizeObserver?.unobserve(s.blockEl);
            wrapperToSlot.delete(s.blockEl);
            syncSlotElementAttrs(nextEl, index);
            applySlotPosition(
              nextEl,
              s.lastY >= 0 ? s.lastY : heights.offsetOf(index)
            );
            wrapperToSlot.set(nextEl, s);
            resizeObserver?.observe(nextEl, { box: 'border-box' });
          }
          s.blockEl = nextEl;
          nextEl.__edBlockIdx = index;
          toKeep.push(s);
        } else if (s.blockIndex >= index + deleteCount) {
          s.blockIndex += delta;
          if (s.blockEl) {
            s.blockEl.__edBlockIdx = s.blockIndex;
          }
          toKeep.push(s);
        } else {
          hideSlot(s);
        }
      }
      blockToSlot.clear();
      for (const s of toKeep) {
        blockToSlot.set(s.blockIndex, s);
      }
      syncViewport();
    },
    unpinBlock: (index, reason) => {
      const wasPinned = (pinMasks.get(index) ?? 0) !== 0;
      pins.unpinBlock(index, reason);
      if (
        wasPinned &&
        (pinMasks.get(index) ?? 0) === 0 &&
        blockToSlot.has(index)
      ) {
        syncViewport();
      }
    },
    updateBlockHeight: (index, node) => {
      if (measuredBlocks.has(index)) return;
      heights.setHeight(index, estimateBlockHeight(node));
    },
  };
  return view;
}
