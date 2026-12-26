import {
  type ChunkedList,
  chunkedGet,
  type CompiledPlugins,
  type CompiledSchema,
  type Descendant,
  isElementNode,
  isTextNode,
  type NodeKey,
  blockAt,
  nodeGet,
} from '../../../core';
import type { BlockPlacer, BlockRect } from '../../../dom/contracts';
import { createBlockElement } from '../../../dom/create-dom';
import { setRuntimeStyle, syncAttr } from '../../../dom/dom-tree';
import {
  registerToroidalPlacerHost,
  type ToroidalPlacerHost,
  type ToroidalSlotChange,
} from '../../../dom/fragments';
import {
  comparePoints,
  findFirstLeafPath,
  findLastLeafPoint,
} from '../../../dom/input-helpers';
import { hasScrollY } from '../../../dom/mount-scroll';
import { observePrintMedia } from '../../../dom/observer';
import {
  createDomReconcilerCore,
  createSlotPinRegistry,
  ensureMixedEmptyTextSpacers,
  kitInjectFlags,
  resolvePinnedKeys,
} from '../../../dom/reconciler';
import {
  adjustVirtualHideSuppress,
  clearDOMSelection,
  getCaretViewportRect,
  getSelectionForEditable,
} from '../../../dom/selection-writes';
import {
  type DOMSpec,
  type EditorDomElement,
  type MountedBlockSlotView,
  SLOT_DIRTY_ALL,
  type WidgetHoleHooks,
} from '../../../dom/types';
import {
  estimateBlockHeight,
  getScrollAnchor,
  HeightMap,
  scrollFix,
} from './height-map';
import { createDomScheduler } from './scheduler';

interface ToroidalSlot {
  blockEl: EditorDomElement | null;
  blockIndex: number;
  hidden: boolean;
  lastLeft: number;
  lastWidth: number;
  lastY: number;
}

const subtractMountedPaginationGap = (
  measured: number,
  gapH: number
): number =>
  gapH > 0 ? Math.max(1, Math.round((measured - gapH) * 2) / 2) : measured;

const measureMountedPaginationGapHeight = (
  el: Element,
  breakHeightResolver: ((key: string) => number) | null,
  zoom = 1
): number => {
  let sum = 0;
  if (breakHeightResolver) {
    const key =
      el.getAttribute('data-editor-node-key') ??
      el.getAttribute('data-widget-key');
    if (key) {
      const excl = breakHeightResolver(key);
      if (excl > 0) sum += excl;
    }
  }
  const gaps = el.querySelectorAll(
    '[data-editor-page-gap-row="true"], [data-editor-page-header-mirror="true"]'
  );
  for (const gap of gaps) {
    const h = (gap.getBoundingClientRect?.().height ?? 0) / zoom;
    if (h > 0) sum += h;
  }
  return sum;
};

const BOUNDARY_STYLE =
  'position:absolute;left:0;right:0;top:0;pointer-events:none;visibility:hidden;';

/**
 * Zero-detach toroidal translate3d virtualized slot pool backed by CM6-style
 * O(log N) balanced HeightMap + Pierre pre-write scroll anchor + shared in-place reconciler core.
 */
export function createToroidalSlotView(
  editable: HTMLElement,
  domSpec?: DOMSpec,
  widgetHooks?: WidgetHoleHooks,
  options?: {
    readonly editor?: import('../../../core').Editor;
    readonly estimatedBlockSize?: number;
    readonly isReadOnly?: () => boolean;
    readonly kit?: () => CompiledPlugins;
    readonly overscan?: number;
    readonly plugins?: () => CompiledPlugins;
    readonly schema?: CompiledSchema;
    readonly viewportHeightPx?: number;
  }
): MountedBlockSlotView {
  const doc = editable.ownerDocument;
  const heights = new HeightMap(256);
  let overscan = Math.max(0, options?.overscan ?? 8);
  let defaultEst =
    typeof options?.estimatedBlockSize === 'number' &&
    options.estimatedBlockSize > 0
      ? options.estimatedBlockSize
      : undefined;
  const estimateHeight = (node: Descendant | null): number =>
    defaultEst ?? (node ? estimateBlockHeight(node) : 32);
  let hasExplicitViewportHeight = options?.viewportHeightPx !== undefined;
  let viewportHeightPx = options?.viewportHeightPx ?? 600;
  const isReadOnly = options?.isReadOnly ?? (() => false);
  const {
    activeHoles,
    clearHoles,
    emitHolesSynced,
    patchElementInPlace,
    removeHolesInSubtree,
    syncHolesInSubtree,
  } = createDomReconcilerCore(
    editable,
    domSpec,
    widgetHooks,
    () => options?.editor?.state.schema ?? options?.schema,
    () => options?.plugins?.() ?? options?.kit?.(),
    isReadOnly,
    options?.editor
  );

  let scrollEl: HTMLElement | null = null;
  let listenerAc: AbortController | null = null;
  let currentChildren: Descendant[] = [];
  let prevChildren: readonly Descendant[] = [];
  let prevChunks: ChunkedList<Descendant> | null = null;
  let childrenProvider: (() => readonly Descendant[]) | null = null;
  let blockGetter: ((index: number) => Descendant | null) | null = null;
  let blockCounter: (() => number) | null = null;
  let lastResolveKey: ((node: Descendant) => NodeKey) | undefined;
  let lastMinHeight = '';
  let activePlacer: BlockPlacer | null = null;
  let idleMeasureCursor = 0;
  let unregisterPlacerHost: (() => void) | null = null;

  const slots: ToroidalSlot[] = [];
  const wrapperToSlot = new Map<Element, ToroidalSlot>();
  const blockToSlot = new Map<number, ToroidalSlot>();
  const pins = createSlotPinRegistry();
  const pinMasks = pins.masks;
  const measuredBlocks = new Set<number>();
  const probedFallbackBlocks = new Set<number>();
  const measuredHeightByType = new Map<string, number>();
  let firstBlockMargins: Readonly<{
    marginBottom: number;
    marginTop: number;
  }> | null = null;
  const marginCacheByClass = new Map<
    string,
    Readonly<{ marginBottom: number; marginTop: number }>
  >();
  const marginCacheByType = new Map<
    string,
    Readonly<{ marginBottom: number; marginTop: number }>
  >();
  const explicitMarginsByIndex = new Map<
    number,
    Readonly<{ marginBottom: number; marginTop: number }>
  >();
  const viewportListeners = new Set<() => void>();
  const slotChangeListeners = new Set<(change: ToroidalSlotChange) => void>();

  const estimateNodeHeight = (node: Descendant): number => {
    const est = defaultEst ?? estimateBlockHeight(node);
    return (defaultEst !== undefined || est <= 40) && isElementNode(node)
      ? (measuredHeightByType.get(node.type) ?? est)
      : est;
  };
  const getTotalCount = (): number =>
    blockCounter
      ? blockCounter()
      : prevChunks
        ? prevChunks.length
        : childrenProvider
          ? childrenProvider().length
          : currentChildren.length;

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
  let lastTopHeight = -1;
  let lastBottomY = -1;
  let lastBottomHeight = -1;

  const syncSlotElementAttrs = (el: EditorDomElement, blockIndex: number) => {
    syncAttr(el, 'data-virtual-slot', 'true');
    syncAttr(el, 'data-editor-node', 'element');
    syncAttr(el, 'data-index', String(blockIndex));
  };

  const createBoundaryEl = (edge: 'bottom' | 'top'): HTMLElement => {
    const el = doc.createElement('div');
    for (const [k, v] of [
      ['aria-hidden', 'true'],
      ['contenteditable', 'false'],
      ['data-editor-viewport-boundary', 'true'],
      ['data-editor-viewport-boundary-edge', edge],
      ['data-editor-viewport-spacer', 'true'],
      ['data-virtual-spacer', 'true'],
      ['data-editor-root-chrome-ignore', 'true'],
    ] as const) {
      el.setAttribute(k, v);
    }
    el.style.cssText = `${BOUNDARY_STYLE}height:0;transform:translate3d(0,0px,0);`;
    return el;
  };

  const syncViewportBoundaries = (
    first: number,
    last: number,
    total: number,
    allowDomInsert = true
  ) => {
    lastViewportFirst = first;
    lastViewportLast = last;
    if (activePlacer) {
      if (topBoundaryEl && allowDomInsert) {
        topBoundaryEl.remove();
        lastTopHeight = -1;
      }
      if (bottomBoundaryEl && allowDomInsert) {
        bottomBoundaryEl.remove();
        lastBottomY = -1;
        lastBottomHeight = -1;
      }
      return;
    }
    if (total > 0 && first > 0) {
      if (!topBoundaryEl) {
        if (!allowDomInsert) return;
        topBoundaryEl = createBoundaryEl('top');
        lastTopHeight = -1;
      }
      const h = heights.offsetOf(first);
      if (h !== lastTopHeight) {
        lastTopHeight = h;
        topBoundaryEl.style.height = `${h}px`;
      }
      if (allowDomInsert && editable.firstChild !== topBoundaryEl) {
        editable.prepend(topBoundaryEl);
      }
    } else if (topBoundaryEl && allowDomInsert) {
      topBoundaryEl.remove();
      lastTopHeight = -1;
    }

    if (total > 0 && last < total - 1) {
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
        bottomBoundaryEl.style.cssText = `${BOUNDARY_STYLE}height:${bottomHeight}px;transform:translate3d(0,${bottomY}px,0);`;
      }
      if (allowDomInsert) {
        const beforeSpacer =
          spacerEl?.parentNode === editable ? spacerEl : null;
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
    if (next === lastMinHeight && !(spacerEl && !spacerEl.isConnected)) return;
    lastMinHeight = next;
    if (scrollEl === editable) {
      if (editable.style.minHeight) editable.style.minHeight = '';
      if (!spacerEl) {
        if (!allowDomInsert) return;
        spacerEl = doc.createElement('div');
        spacerEl.setAttribute('data-virtual-spacer', 'true');
        spacerEl.setAttribute('data-editor-root-chrome-ignore', 'true');
        spacerEl.style.cssText =
          'pointer-events:none;visibility:hidden;width:1px;';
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

  const rectForIndex = (index: number): BlockRect => {
    if (activePlacer) {
      return activePlacer.rectOf(index);
    }
    return { left: 0, top: heights.offsetOf(index), width: 0 };
  };

  const totalSurfaceHeight = (): number =>
    activePlacer ? activePlacer.totalHeight() : heights.totalHeight();

  let breakHeightResolver: ((key: string) => number) | null = null;

  const resolveEditableZoom = (): number => {
    const ow = editable.offsetWidth;
    if (ow <= 0) return 1;
    const rw = editable.getBoundingClientRect?.().width ?? ow;
    const z = rw / ow;
    return Number.isFinite(z) && z > 0.05 ? z : 1;
  };

  const applySlotPosition = (
    el: HTMLElement,
    y: number,
    x = 0,
    width = 0,
    zeroMargins = true
  ) => {
    // Clear complementary right/width so RUNTIME_STYLES never leaks stale mode styles.
    setRuntimeStyle(el, 'virtual', {
      position: 'absolute',
      left: '0',
      ...(width > 0
        ? { right: null, width: `${width}px` }
        : { right: '0', width: null }),
      top: '0',
      ...(zeroMargins ? { 'margin-top': '0', 'margin-bottom': '0' } : {}),
      transform: `translate3d(${x}px, ${y}px, 0)`,
    });
  };

  const setSlotRect = (slot: ToroidalSlot, rect: BlockRect) => {
    const x = rect.left;
    const y = rect.top;
    const w = rect.width;
    if (slot.lastY !== y || slot.lastLeft !== x || slot.lastWidth !== w) {
      const hadY = slot.lastY >= 0 && slot.lastWidth === w;
      slot.lastY = y;
      slot.lastLeft = x;
      slot.lastWidth = w;
      if (slot.blockEl) {
        if (hadY) {
          setRuntimeStyle(slot.blockEl, 'virtual', {
            transform: `translate3d(${x}px, ${y}px, 0)`,
          });
        } else {
          applySlotPosition(slot.blockEl, y, x, w);
        }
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

  const getViewportMetrics = () => {
    const win = doc.defaultView;
    const vv = win?.visualViewport;
    const winH =
      win && win.innerHeight > 0
        ? vv && vv.height > 0 && vv.height < win.innerHeight
          ? vv.height
          : win.innerHeight
        : viewportHeightPx;
    const zoom = activePlacer ? resolveEditableZoom() : 1;
    if (isWindowScrollMode()) {
      return {
        scrollTop:
          Math.max(0, -(editable.getBoundingClientRect?.().top ?? 0)) / zoom,
        viewportHeight: winH / zoom,
      };
    }
    const rawVh = scrollEl?.clientHeight ?? 0;
    const maxVh = hasExplicitViewportHeight ? viewportHeightPx : winH;
    const vh = rawVh > 0 ? Math.min(rawVh, maxVh) : maxVh;
    if (activePlacer && scrollEl && scrollEl !== editable) {
      const edRect = editable.getBoundingClientRect?.();
      const scRect = scrollEl.getBoundingClientRect?.();
      if (edRect && scRect && (scRect.height > 0 || edRect.height > 0)) {
        const scZoom =
          scrollEl.offsetWidth > 0 && scRect.width > 0
            ? scRect.width / scrollEl.offsetWidth
            : 1;
        const effScZoom = Number.isFinite(scZoom) && scZoom > 0.05 ? scZoom : 1;
        const visibleTop = Math.max(0, scRect.top);
        const effVh =
          rawVh > 0
            ? Math.min(rawVh * effScZoom, winH)
            : scRect.height > 0
              ? Math.min(scRect.height, winH)
              : maxVh;
        return {
          scrollTop: Math.max(0, (visibleTop - edRect.top) / zoom),
          viewportHeight: Math.max(1, effVh / zoom),
        };
      }
    }
    return {
      scrollTop: (scrollEl?.scrollTop ?? 0) / zoom,
      viewportHeight: vh / zoom,
    };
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
        setSlotRect(s, rectForIndex(s.blockIndex));
      }
    }
    syncViewportBoundaries(
      lastViewportFirst,
      lastViewportLast,
      getTotalCount(),
      allowDomInsert
    );
    setMinHeight(totalSurfaceHeight(), allowDomInsert);
    if (!skipScrollFix) scrollFix(scrollEl, anchor);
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
        if (key === 'toroidal:resize') {
          if (!pendingResize) return null;
          pendingResize = false;
        }
        const flushGen = lastFlush;
        const batch = readBatch();
        if (!batch.length) return null;
        const useWinScroll = isWindowScrollMode();
        const curTop = getViewportMetrics().scrollTop;
        const changed: Array<{
          readonly measured: number;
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
          const zoom = resolveEditableZoom();
          const mountedGapH = measureMountedPaginationGapHeight(
            target,
            breakHeightResolver,
            zoom
          );
          const naturalMeasured = subtractMountedPaginationGap(
            measured,
            mountedGapH
          );
          const prev = heights.getHeight(slot.blockIndex);
          probedFallbackBlocks.delete(slot.blockIndex);
          measuredBlocks.add(slot.blockIndex);
          const blockNode = slot.blockEl?.__edNode;
          if (
            blockNode &&
            isElementNode(blockNode) &&
            estimateBlockHeight(blockNode) <= 40
          ) {
            measuredHeightByType.set(blockNode.type, naturalMeasured);
          }
          if (Math.abs(prev - naturalMeasured) >= 0.05) {
            const prevOffset = heights.offsetOf(slot.blockIndex);
            changed.push({ measured: naturalMeasured, slot });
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
                (naturalMeasured < prev &&
                  prevOffset + naturalMeasured <= curTop)
              ) {
                aboveDelta += naturalMeasured - prev;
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
          const target = useWinScroll ? doc.defaultView : scrollEl;
          if (target && typeof target.scrollBy === 'function') {
            target.scrollBy({
              behavior: 'instant' as ScrollBehavior,
              top: aboveDelta,
            });
          } else if (scrollEl) scrollEl.scrollTop += aboveDelta;
        }
        syncViewport();
      },
    });
  };

  scheduler.onFontsReady(() => {
    scheduleResizeFlush(() => {
      const zoom = resolveEditableZoom();
      const batch: Array<readonly [Element, number, ToroidalSlot]> = [];
      for (const s of slots) {
        if (s.hidden || s.blockIndex < 0 || !s.blockEl?.isConnected) continue;
        const rect = s.blockEl.getBoundingClientRect?.();
        if (rect && rect.height > 0) {
          batch.push([s.blockEl, rect.height / zoom, s]);
        }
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
          const h =
            entry.borderBoxSize?.[0]?.blockSize ??
            entry.contentRect?.height ??
            0;
          if (h > 0) {
            pendingResizeEntries.set(entry.target, [h, slot]);
            queued = true;
          }
        }
        if (queued) {
          pendingResize = true;
          scheduleResizeFlush(() => {
            const batch = [...pendingResizeEntries].map(
              ([el, [h, slot]]) => [el, h, slot] as const
            );
            pendingResizeEntries.clear();
            return batch;
          }, 'toroidal:resize');
        }
      })
    : null;

  const acquireSlot = (): ToroidalSlot => {
    for (const s of slots) if (s.hidden) return s;
    const slot: ToroidalSlot = {
      blockEl: null,
      blockIndex: -1,
      hidden: true,
      lastLeft: 0,
      lastWidth: 0,
      lastY: -1,
    };
    slots.push(slot);
    return slot;
  };

  const marginClassKey = (el: HTMLElement, node: Descendant): string =>
    `${el.tagName}|${el.className}|${isElementNode(node) ? node.type : ''}`;

  const prepareSlot = (
    slot: ToroidalSlot,
    blockIndex: number,
    node: Descendant,
    deferMarginZero = false
  ): EditorDomElement => {
    if (slot.blockEl) {
      resizeObserver?.unobserve(slot.blockEl);
      wrapperToSlot.delete(slot.blockEl);
      removeHolesInSubtree(slot.blockEl, false);
      slot.blockEl.remove();
    }
    const activeKit = options?.plugins?.() ?? options?.kit?.();
    const blockEl = createBlockElement(
      doc,
      node,
      blockIndex,
      domSpec,
      widgetHooks,
      lastResolveKey,
      options?.editor?.state.schema ?? options?.schema,
      activeKit,
      [blockIndex],
      isReadOnly(),
      false,
      options?.editor
    );
    syncSlotElementAttrs(blockEl, blockIndex);
    ensureMixedEmptyTextSpacers(blockEl, node, lastResolveKey);
    const inlineMt = blockEl.style.marginTop;
    const inlineMb = blockEl.style.marginBottom;
    if (inlineMt || inlineMb) {
      const mt = Number.parseFloat(inlineMt) || 0;
      const mb = Number.parseFloat(inlineMb) || 0;
      explicitMarginsByIndex.set(blockIndex, {
        marginBottom: mb,
        marginTop: mt,
      });
    }
    const rect = rectForIndex(blockIndex);
    const shouldDeferZero =
      deferMarginZero &&
      !inlineMt &&
      !inlineMb &&
      (blockIndex === 0
        ? firstBlockMargins === null
        : !marginCacheByClass.has(marginClassKey(blockEl, node)));
    applySlotPosition(
      blockEl,
      rect.top,
      rect.left,
      rect.width,
      !shouldDeferZero
    );
    slot.blockEl = blockEl;
    slot.blockIndex = blockIndex;
    slot.hidden = false;
    slot.lastLeft = rect.left;
    slot.lastWidth = rect.width;
    slot.lastY = rect.top;
    wrapperToSlot.set(blockEl, slot);
    blockToSlot.set(blockIndex, slot);
    return blockEl;
  };

  const patchSlotInPlace = (
    slot: ToroidalSlot,
    index: number,
    node: Descendant,
    forceSpecRefresh: boolean,
    resolveKey?: (node: Descendant) => NodeKey
  ) => {
    if (!slot.blockEl) return;
    const nextEl = patchElementInPlace(
      slot.blockEl,
      slot.blockEl.__edNode,
      node,
      [index],
      resolveKey ?? lastResolveKey ?? (() => 0 as unknown as NodeKey),
      undefined,
      forceSpecRefresh,
      true
    );
    if (nextEl !== slot.blockEl) {
      resizeObserver?.unobserve(slot.blockEl);
      wrapperToSlot.delete(slot.blockEl);
      const fallbackRect = rectForIndex(index);
      applySlotPosition(
        nextEl,
        slot.lastY >= 0 ? slot.lastY : fallbackRect.top,
        slot.lastY >= 0 ? slot.lastLeft : fallbackRect.left,
        slot.lastY >= 0 ? slot.lastWidth : fallbackRect.width
      );
      wrapperToSlot.set(nextEl, slot);
      resizeObserver?.observe(nextEl, { box: 'border-box' });
    }
    syncSlotElementAttrs(nextEl, index);
    slot.blockEl = nextEl;
    nextEl.__edBlockIdx = index;
  };

  const findNextSlotSibling = (blockIndex: number): Node | null => {
    let nextSibling: Node | null = null;
    let smallest = Number.POSITIVE_INFINITY;
    for (const [idx, s] of blockToSlot) {
      if (
        idx > blockIndex &&
        idx < smallest &&
        s.blockEl?.parentNode === editable
      ) {
        smallest = idx;
        nextSibling = s.blockEl;
      }
    }
    return (
      nextSibling ??
      (bottomBoundaryEl?.parentNode === editable
        ? bottomBoundaryEl
        : spacerEl?.parentNode === editable
          ? spacerEl
          : null)
    );
  };

  const insertBeforeOrAppend = (node: Node, anchor: Node | null) => {
    if (anchor?.parentNode) anchor.parentNode.insertBefore(node, anchor);
    else editable.append(node);
  };

  let pinnedSelectionAnchor: number | null = null;
  let selectionDragActive = false;
  const externalSelectionPins = new Set<number>();
  const syncSelectionAnchorPin = (total: number) => {
    const domSel = getSelectionForEditable(editable);
    const pinAnchor = Boolean(
      selectionDragActive &&
      domSel?.anchorNode &&
      editable.contains(domSel.anchorNode)
    );
    let anchorIdx: number | null = null;
    if (pinAnchor && domSel?.anchorNode) {
      for (const s of slots) {
        if (!s.hidden && s.blockEl?.contains(domSel.anchorNode)) {
          anchorIdx = s.blockIndex;
          break;
        }
      }
    }
    if (
      pinnedSelectionAnchor !== null &&
      (pinnedSelectionAnchor !== anchorIdx || pinnedSelectionAnchor >= total)
    ) {
      if (!externalSelectionPins.has(pinnedSelectionAnchor)) {
        pins.unpinBlock(pinnedSelectionAnchor, 'selection');
      }
      pinnedSelectionAnchor = null;
    }
    if (anchorIdx !== null && anchorIdx >= 0 && anchorIdx < total) {
      pins.pinBlock(anchorIdx, 'selection');
      pinnedSelectionAnchor = anchorIdx;
    }
  };

  let virtualHideSuppressTimer: ReturnType<typeof setTimeout> | null = null;
  const acquireVirtualHideSuppress = () => {
    if (virtualHideSuppressTimer !== null) {
      clearTimeout(virtualHideSuppressTimer);
    } else {
      adjustVirtualHideSuppress(editable, 1);
    }
    virtualHideSuppressTimer = setTimeout(() => {
      virtualHideSuppressTimer = null;
      adjustVirtualHideSuppress(editable, -1);
    }, 0);
  };

  const hideSlot = (slot: ToroidalSlot, forceRemove = false) => {
    if (slot.blockEl) {
      const domSel = getSelectionForEditable(editable);
      const holdsSelection = Boolean(
        domSel &&
        ((domSel.anchorNode && slot.blockEl.contains(domSel.anchorNode)) ||
          (domSel.focusNode && slot.blockEl.contains(domSel.focusNode)))
      );
      if (
        holdsSelection &&
        !forceRemove &&
        selectionDragActive &&
        slot.blockIndex >= 0 &&
        slot.blockIndex < getTotalCount()
      ) {
        if (
          pinnedSelectionAnchor !== null &&
          pinnedSelectionAnchor !== slot.blockIndex &&
          !externalSelectionPins.has(pinnedSelectionAnchor)
        ) {
          pins.unpinBlock(pinnedSelectionAnchor, 'selection');
        }
        pins.pinBlock(slot.blockIndex, 'selection');
        pinnedSelectionAnchor = slot.blockIndex;
        return;
      }
      resizeObserver?.unobserve(slot.blockEl);
      wrapperToSlot.delete(slot.blockEl);
      removeHolesInSubtree(slot.blockEl, false);
      if (holdsSelection) {
        acquireVirtualHideSuppress();
        try {
          clearDOMSelection(domSel);
        } catch {
          // Ignore selection clear failures in detached documents.
        }
      }
      slot.blockEl.remove();
    }
    if (slot.blockIndex >= 0) blockToSlot.delete(slot.blockIndex);
    slot.blockIndex = -1;
    slot.blockEl = null;
    slot.hidden = true;
    slot.lastLeft = 0;
    slot.lastWidth = 0;
    slot.lastY = -1;
  };

  const syncViewport = (scrollTop?: number) => {
    lastFlush += 1;
    const total = getTotalCount();
    if (total === 0) {
      scheduler.runUpdate(() => {
        for (const s of slots) hideSlot(s, true);
        syncViewportBoundaries(0, -1, 0);
        setMinHeight(0);
      });
      emitHolesSynced(true);
      return;
    }
    const metrics = getViewportMetrics();
    const top = scrollTop ?? metrics.scrollTop;
    let first: number;
    let last: number;
    if (printing) {
      first = 0;
      last = total - 1;
    } else if (activePlacer) {
      const [pStart, pEnd] = activePlacer.rangeFor(
        top,
        top + metrics.viewportHeight
      );
      first = Math.max(0, pStart - overscan);
      last = Math.min(total - 1, Math.max(pStart, pEnd) + overscan);
    } else {
      first = Math.max(0, heights.indexAt(top) - overscan);
      last = Math.min(
        total - 1,
        heights.indexAt(top + metrics.viewportHeight) + overscan
      );
    }

    const hysteresis =
      overscan > 0 ? Math.min(4, Math.max(2, Math.floor(overscan / 2))) : 0;
    if (hysteresis > 0) {
      const keepMin = Math.max(0, first - hysteresis);
      const keepMax = Math.min(total - 1, last + hysteresis);
      for (const s of slots) {
        if (s.hidden || s.blockIndex < 0 || s.blockIndex >= total) continue;
        if (s.blockIndex >= keepMin && s.blockIndex < first) {
          first = s.blockIndex;
        }
        if (s.blockIndex <= keepMax && s.blockIndex > last) last = s.blockIndex;
      }
    }

    syncSelectionAnchorPin(total);
    const wanted = new Set<number>();
    for (let i = first; i <= last; i += 1) wanted.add(i);
    for (const [idx, mask] of pinMasks) {
      if (mask !== 0 && idx >= 0 && idx < total) wanted.add(idx);
    }

    const active = doc.activeElement;
    const unmountedIndices: number[] = [];
    for (const s of slots) {
      if (s.hidden || wanted.has(s.blockIndex)) continue;
      if (s.blockIndex < total && active && s.blockEl?.contains(active)) {
        wanted.add(s.blockIndex);
      } else {
        const prevIdx = s.blockIndex;
        hideSlot(s);
        if (s.hidden && prevIdx >= 0) unmountedIndices.push(prevIdx);
      }
    }

    const pendingInserts: Array<{
      readonly blockEl: EditorDomElement;
      readonly blockIndex: number;
      readonly node: Descendant;
    }> = [];
    const probeMargins = true;
    const orderedWanted = [...wanted].sort((a, b) => a - b);
    for (const idx of orderedWanted) {
      const existing = blockToSlot.get(idx);
      if (existing?.blockEl && existing.blockEl.parentNode === editable) {
        setSlotRect(existing, rectForIndex(idx));
      } else {
        const block = getBlockAt(idx);
        if (block) {
          pendingInserts.push({
            blockEl: prepareSlot(
              existing ?? acquireSlot(),
              idx,
              block,
              probeMargins
            ),
            blockIndex: idx,
            node: block,
          });
        }
      }
    }
    for (let groupStart = 0; groupStart < pendingInserts.length;) {
      const anchor = findNextSlotSibling(pendingInserts[groupStart].blockIndex);
      let groupEnd = groupStart + 1;
      while (
        groupEnd < pendingInserts.length &&
        findNextSlotSibling(pendingInserts[groupEnd].blockIndex) === anchor
      ) {
        groupEnd += 1;
      }
      if (groupEnd - groupStart === 1) {
        insertBeforeOrAppend(pendingInserts[groupStart].blockEl, anchor);
      } else {
        const frag = doc.createDocumentFragment();
        for (let i = groupStart; i < groupEnd; i += 1) {
          frag.append(pendingInserts[i].blockEl);
        }
        insertBeforeOrAppend(frag, anchor);
      }
      groupStart = groupEnd;
    }
    if (probeMargins && pendingInserts.length > 0) {
      const win = doc.defaultView;
      for (const item of pendingInserts) {
        if (
          explicitMarginsByIndex.has(item.blockIndex) ||
          !win ||
          typeof win.getComputedStyle !== 'function'
        ) {
          continue;
        }
        if (item.blockIndex === 0) {
          if (firstBlockMargins === null) {
            const cs = win.getComputedStyle(item.blockEl);
            firstBlockMargins = {
              marginBottom: Number.parseFloat(cs.marginBottom) || 0,
              marginTop: Number.parseFloat(cs.marginTop) || 0,
            };
            setRuntimeStyle(item.blockEl, 'virtual', {
              'margin-bottom': '0',
              'margin-top': '0',
            });
          }
          continue;
        }
        const clsKey = marginClassKey(item.blockEl, item.node);
        if (!marginCacheByClass.has(clsKey)) {
          const cs = win.getComputedStyle(item.blockEl);
          const pair = {
            marginBottom: Number.parseFloat(cs.marginBottom) || 0,
            marginTop: Number.parseFloat(cs.marginTop) || 0,
          };
          marginCacheByClass.set(clsKey, pair);
          if (isElementNode(item.node)) {
            marginCacheByType.set(item.node.type, pair);
          }
          setRuntimeStyle(item.blockEl, 'virtual', {
            'margin-bottom': '0',
            'margin-top': '0',
          });
        }
      }
    }
    for (const item of pendingInserts) {
      resizeObserver?.observe(item.blockEl, { box: 'border-box' });
      if (lastResolveKey) {
        syncHolesInSubtree(item.blockEl, item.node, lastResolveKey);
      }
    }

    syncViewportBoundaries(first, last, total);
    repairSlotDomOrder();
    setMinHeight(totalSurfaceHeight());
    emitHolesSynced(true);
    if (
      slotChangeListeners.size > 0 &&
      (pendingInserts.length > 0 || unmountedIndices.length > 0)
    ) {
      const change: ToroidalSlotChange = {
        mounted: pendingInserts.map((item) => [item.blockIndex, item.blockEl]),
        unmounted: unmountedIndices,
      };
      for (const l of Array.from(slotChangeListeners)) l(change);
    }
    for (const l of viewportListeners) l();
  };

  let batching = false;
  let batchMinHeightChanged = Number.POSITIVE_INFINITY;
  let activeCompSlots: Map<
    NodeKey,
    { readonly key: NodeKey; readonly nextIdx: number; slot?: ToroidalSlot }
  > | null = null;
  let activeCompSlotSet: Set<ToroidalSlot> | null = null;
  let needsOrderRepair = false;

  const repairSlotDomOrder = (checkDetached = false) => {
    if (pins.firstPin('composition') >= 0) return;
    let hasDetached = false;
    if (checkDetached) {
      for (const s of blockToSlot.values()) {
        if (!s.hidden && (!s.blockEl || s.blockEl.parentNode !== editable)) {
          hasDetached = true;
          break;
        }
      }
    }
    if (!needsOrderRepair && !hasDetached) return;
    needsOrderRepair = false;
    const ordered = [...blockToSlot.entries()].sort((a, b) => a[0] - b[0]);
    let nextEl: Node | null =
      bottomBoundaryEl?.parentNode === editable
        ? bottomBoundaryEl
        : spacerEl?.parentNode === editable
          ? spacerEl
          : null;
    let rebuilt = false;
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      const [idx, slot] = ordered[i];
      let el = slot.blockEl;
      if (!el || el.parentNode !== editable) {
        const node = getBlockAt(idx);
        if (!node) continue;
        el = prepareSlot(slot, idx, node);
        insertBeforeOrAppend(el, nextEl);
        resizeObserver?.observe(el, { box: 'border-box' });
        if (lastResolveKey) syncHolesInSubtree(el, node, lastResolveKey);
        rebuilt = true;
      } else if (el.nextSibling !== nextEl) {
        insertBeforeOrAppend(el, nextEl);
      }
      nextEl = el;
    }
    if (rebuilt) emitHolesSynced();
  };

  let batchChangedIndices: number[] = [];

  const placerHostApi: ToroidalPlacerHost = {
    consumeChangedIndices: () => {
      if (batchChangedIndices.length === 0) return [];
      const out = batchChangedIndices;
      batchChangedIndices = [];
      return out;
    },
    getBlockMargins: (index) => {
      const explicit = explicitMarginsByIndex.get(index);
      if (explicit) return explicit;
      const slot = blockToSlot.get(index);
      const node = slot?.blockEl?.__edNode ?? getBlockAt(index);
      if (index === 0) {
        if (firstBlockMargins) return firstBlockMargins;
        const win = doc.defaultView;
        if (
          slot?.blockEl?.isConnected &&
          win &&
          typeof win.getComputedStyle === 'function'
        ) {
          setRuntimeStyle(slot.blockEl, 'virtual', {
            'margin-bottom': null,
            'margin-top': null,
          });
          const cs = win.getComputedStyle(slot.blockEl);
          firstBlockMargins = {
            marginBottom: Number.parseFloat(cs.marginBottom) || 0,
            marginTop: Number.parseFloat(cs.marginTop) || 0,
          };
          setRuntimeStyle(slot.blockEl, 'virtual', {
            'margin-bottom': '0',
            'margin-top': '0',
          });
          return firstBlockMargins;
        }
        return undefined;
      }
      if (slot?.blockEl && node) {
        const clsKey = marginClassKey(slot.blockEl, node);
        const byCls = marginCacheByClass.get(clsKey);
        if (byCls) return byCls;
        const win = doc.defaultView;
        if (
          slot.blockEl.isConnected &&
          win &&
          typeof win.getComputedStyle === 'function'
        ) {
          setRuntimeStyle(slot.blockEl, 'virtual', {
            'margin-bottom': null,
            'margin-top': null,
          });
          const cs = win.getComputedStyle(slot.blockEl);
          const pair = {
            marginBottom: Number.parseFloat(cs.marginBottom) || 0,
            marginTop: Number.parseFloat(cs.marginTop) || 0,
          };
          setRuntimeStyle(slot.blockEl, 'virtual', {
            'margin-bottom': '0',
            'margin-top': '0',
          });
          marginCacheByClass.set(clsKey, pair);
          if (isElementNode(node)) {
            marginCacheByType.set(node.type, pair);
          }
          return pair;
        }
      }
      if (node && isElementNode(node)) {
        return marginCacheByType.get(node.type);
      }
      return undefined;
    },
    getMountedSlot: (index) => blockToSlot.get(index)?.blockEl ?? null,
    getMountedSlots: () => {
      const out = new Map<number, HTMLElement>();
      for (const [idx, s] of blockToSlot) {
        if (!s.hidden && s.blockEl?.isConnected) out.set(idx, s.blockEl);
      }
      return out;
    },
    getNaturalHeight: (index) => heights.getHeight(index),
    getScrollContainer: () => (isWindowScrollMode() ? null : scrollEl),
    hasUnmeasuredBlocks: () => {
      const total = getTotalCount();
      return (
        total > 0 && measuredBlocks.size + probedFallbackBlocks.size < total
      );
    },
    isBlockMeasured: (index) => measuredBlocks.has(index),
    isPrinting: () => printing,
    measureNextBatch: (maxBudgetMs) => {
      const total = getTotalCount();
      if (
        total === 0 ||
        measuredBlocks.size + probedFallbackBlocks.size >= total
      ) {
        return false;
      }
      const now =
        typeof performance !== 'undefined' &&
        typeof performance.now === 'function'
          ? () => performance.now()
          : () => Date.now();
      const startMs = now();
      const activeKit = options?.plugins?.() ?? options?.kit?.();
      const activeSchema = options?.editor?.state.schema ?? options?.schema;
      let anyChanged = false;
      let inspected = 0;

      while (
        inspected < total &&
        measuredBlocks.size + probedFallbackBlocks.size < total
      ) {
        if (idleMeasureCursor >= total) idleMeasureCursor = 0;
        const idx = idleMeasureCursor;
        idleMeasureCursor += 1;
        inspected += 1;

        if (measuredBlocks.has(idx) || probedFallbackBlocks.has(idx)) continue;
        const node = getBlockAt(idx);
        if (!node) {
          measuredBlocks.add(idx);
          continue;
        }

        const existingSlot = blockToSlot.get(idx);
        const zoom = resolveEditableZoom();
        if (existingSlot?.blockEl?.isConnected) {
          const rect = existingSlot.blockEl.getBoundingClientRect?.();
          if (rect && rect.height > 0) {
            const gapH = measureMountedPaginationGapHeight(
              existingSlot.blockEl,
              breakHeightResolver,
              zoom
            );
            const naturalH = subtractMountedPaginationGap(
              rect.height / zoom,
              gapH
            );
            probedFallbackBlocks.delete(idx);
            measuredBlocks.add(idx);
            if (Math.abs(heights.getHeight(idx) - naturalH) >= 0.5) {
              heights.setHeight(idx, naturalH);
              batchChangedIndices.push(idx);
              anyChanged = true;
            }
          }
        } else {
          const probeEl = createBlockElement(
            doc,
            node,
            idx,
            domSpec,
            widgetHooks,
            lastResolveKey,
            activeSchema,
            activeKit,
            [idx],
            isReadOnly(),
            false,
            options?.editor
          );
          const placerW = activePlacer ? activePlacer.rectOf(idx).width : 0;
          probeEl.setAttribute('data-editor-root-chrome-ignore', 'true');
          probeEl.style.cssText = `position:absolute;left:0;${placerW > 0 ? `width:${placerW}px;` : 'right:0;'}top:-99999px;visibility:hidden;pointer-events:none;`;
          editable.append(probeEl);
          const rect = probeEl.getBoundingClientRect?.();
          const isUnmountedPortal =
            probeEl.hasAttribute('data-editor-widget-host') ||
            probeEl.querySelector('[data-widget-portal]') !== null;
          probeEl.remove();
          const measuredH = rect && rect.height > 0 ? rect.height / zoom : 0;
          if (measuredH > 0 || !isUnmountedPortal) {
            probedFallbackBlocks.delete(idx);
            measuredBlocks.add(idx);
          } else {
            probedFallbackBlocks.add(idx);
          }
          if (
            measuredH > 0 &&
            Math.abs(heights.getHeight(idx) - measuredH) >= 0.5
          ) {
            heights.setHeight(idx, measuredH);
            batchChangedIndices.push(idx);
            anyChanged = true;
          }
        }

        if (now() - startMs >= maxBudgetMs) break;
      }

      if (anyChanged) {
        for (const l of viewportListeners) l();
      }
      return measuredBlocks.size + probedFallbackBlocks.size < total;
    },
    setBreakHeightResolver: (resolver) => {
      breakHeightResolver = resolver;
    },
    setPlacer: (placer, opts) => {
      let anchorIdx = -1;
      let oldAnchorTop = 0;
      if (opts?.preserveAnchor && activePlacer && placer) {
        const vp = getViewportMetrics();
        if (vp.scrollTop > 1) {
          let bestIdx = -1;
          let bestTop = Number.POSITIVE_INFINITY;
          for (const [idx, s] of blockToSlot) {
            if (s.hidden) continue;
            const rTop = activePlacer.rectOf(idx).top;
            if (
              rTop >= vp.scrollTop - heights.getHeight(idx) &&
              rTop < bestTop
            ) {
              bestTop = rTop;
              bestIdx = idx;
            }
          }
          if (bestIdx >= 0) {
            anchorIdx = bestIdx;
            oldAnchorTop = bestTop;
          }
        }
      }
      activePlacer = placer;
      if (placer) {
        editable.style.overflowAnchor = 'none';
      }
      syncViewport();
      if (anchorIdx >= 0 && placer) {
        const delta = placer.rectOf(anchorIdx).top - oldAnchorTop;
        if (Math.abs(delta) >= 0.5) {
          const zoom = resolveEditableZoom();
          const pxDelta = delta * zoom;
          if (isWindowScrollMode()) {
            doc.defaultView?.scrollBy?.({
              behavior: 'instant' as ScrollBehavior,
              top: pxDelta,
            });
          } else if (scrollEl) {
            scrollEl.scrollTop += pxDelta;
          }
          syncViewport();
        }
      }
    },
    subscribeSlotsChanged: (listener) => {
      slotChangeListeners.add(listener);
      return () => {
        slotChangeListeners.delete(listener);
      };
    },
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
      listenerAc?.abort();
      listenerAc = new AbortController();
      const opts = { passive: true, signal: listenerAc.signal };
      pinnedSelectionAnchor = null;
      selectionDragActive = false;
      if (container !== undefined && container !== null) {
        if (container.hasAttribute('data-editor-pagination-shell')) {
          let found: HTMLElement | null = null;
          for (
            let cur = container.parentElement;
            cur && cur !== doc.documentElement;
            cur = cur.parentElement
          ) {
            if (hasScrollY(cur)) {
              found = cur;
              break;
            }
          }
          scrollEl = found;
        } else {
          scrollEl = container;
        }
      } else if (container === null) {
        scrollEl = null;
      } else {
        const win = doc.defaultView;
        const edOv = win?.getComputedStyle?.(editable)?.overflowY;
        const parent = editable.parentElement;
        if (parent?.hasAttribute('data-editor-pagination-shell')) {
          let found: HTMLElement | null = null;
          for (
            let cur = parent.parentElement;
            cur && cur !== doc.documentElement;
            cur = cur.parentElement
          ) {
            if (hasScrollY(cur)) {
              found = cur;
              break;
            }
          }
          scrollEl = found;
        } else {
          const parentOv =
            parent && win?.getComputedStyle
              ? win.getComputedStyle(parent).overflowY
              : undefined;
          scrollEl =
            edOv === 'visible' &&
            !/^(auto|scroll|overlay)$/.test(parentOv ?? '')
              ? null
              : parent;
        }
      }
      if (scrollEl === editable) {
        editable.style.minHeight = '';
        lastMinHeight = '';
      }
      const sync = () => syncViewport();
      scrollEl?.addEventListener('scroll', sync, opts);
      const win = doc.defaultView;
      if (win) {
        if (scrollEl === null || scrollEl === editable) {
          win.addEventListener(
            'scroll',
            () => {
              if (isWindowScrollMode()) syncViewport();
            },
            opts
          );
          win.addEventListener('resize', sync, opts);
          win.visualViewport?.addEventListener('scroll', sync, opts);
        }
        win.visualViewport?.addEventListener('resize', sync, opts);
        const onEnd = () => {
          selectionDragActive = false;
        };
        win.addEventListener('pointerup', onEnd, opts);
        win.addEventListener('pointercancel', onEnd, opts);
      }
      editable.addEventListener(
        'pointerdown',
        () => {
          selectionDragActive = true;
        },
        opts
      );
      stopPrintMedia?.();
      stopPrintMedia = observePrintMedia(win, (next) => {
        if (printing === next) return;
        printing = next;
        syncViewport();
      });
      unregisterPlacerHost?.();
      unregisterPlacerHost = registerToroidalPlacerHost(
        editable,
        placerHostApi
      );
      syncViewport();
    },
    clearPins: (reason) => {
      if (reason === 'selection') externalSelectionPins.clear();
      pins.clearPins(reason);
      if (reason === 'composition') repairSlotDomOrder(true);
    },
    destroy: () => {
      unregisterPlacerHost?.();
      unregisterPlacerHost = null;
      activePlacer = null;
      if (virtualHideSuppressTimer !== null) {
        clearTimeout(virtualHideSuppressTimer);
        virtualHideSuppressTimer = null;
        adjustVirtualHideSuppress(editable, -1);
      }
      stopPrintMedia?.();
      stopPrintMedia = null;
      scheduler.destroy();
      pendingResize = false;
      pendingResizeEntries.clear();
      resizeObserver?.disconnect();
      listenerAc?.abort();
      listenerAc = null;
      scrollEl = null;
      pinnedSelectionAnchor = null;
      selectionDragActive = false;
      clearHoles();
      for (const s of slots) {
        s.blockEl?.remove();
        s.blockEl = null;
      }
      spacerEl?.remove();
      topBoundaryEl?.remove();
      bottomBoundaryEl?.remove();
      spacerEl = null;
      topBoundaryEl = null;
      bottomBoundaryEl = null;
      editable.style.minHeight = '';
      lastMinHeight = '';
      viewportListeners.clear();
      slotChangeListeners.clear();
      blockToSlot.clear();
      wrapperToSlot.clear();
      pinMasks.clear();
      measuredBlocks.clear();
      probedFallbackBlocks.clear();
      firstBlockMargins = null;
      marginCacheByClass.clear();
      marginCacheByType.clear();
      explicitMarginsByIndex.clear();
      slots.length = 0;
      needsOrderRepair = false;
    },
    firstPin: pins.firstPin,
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
    navigateVertical: (ed, el, p, forward, root, hitPoint) => {
      const idx = p.path[0] + (forward ? 1 : -1);
      const bk = blockAt(ed, idx, root);
      const nextEl = bk && (blockToSlot.get(idx)?.blockEl ?? null);
      if (
        nextEl &&
        !/Firefox/i.test(
          el.ownerDocument.defaultView?.navigator?.userAgent ?? ''
        )
      ) {
        return null;
      }
      const r = getCaretViewportRect(el);
      const x = r ? r.left + 2 : 0;
      if (r) {
        const dy = Math.max(4, r.height * 0.5);
        const same = hitPoint(x, forward ? r.bottom + dy : r.top - dy);
        if (
          same?.path[0] === p.path[0] &&
          (forward ? comparePoints(same, p) > 0 : comparePoints(same, p) < 0)
        ) {
          return same;
        }
      }
      const pt = isElementNode(bk)
        ? forward
          ? { offset: 0, path: findFirstLeafPath(bk.children, [idx]) }
          : findLastLeafPoint(bk, [idx])
        : null;
      if (!pt) return null;
      const br = r && nextEl?.getBoundingClientRect?.();
      const h =
        br && br.height > 0
          ? hitPoint(x, forward ? br.top + 4 : br.bottom - 4)
          : null;
      if (h?.path[0] === idx) return h;
      const lf = nodeGet(ed, pt.path, root);
      return {
        offset: isTextNode(lf) ? Math.min(p.offset, lf.text.length) : 0,
        path: pt.path,
      };
    },
    revealBlock: (index) => {
      if (index < 0 || index >= getTotalCount()) return false;
      const offset = rectForIndex(index).top;
      const height = heights.getHeight(index);
      const vp = getViewportMetrics();
      if (
        offset >= vp.scrollTop &&
        offset + height <= vp.scrollTop + vp.viewportHeight &&
        blockToSlot.has(index)
      ) {
        return false;
      }
      view.scrollTo?.(
        Math.max(
          0,
          Math.round(offset - Math.max(0, (vp.viewportHeight - height) / 3))
        )
      );
      return true;
    },
    mountAll: (children, resolveKey, chunks) => {
      currentChildren = chunks ? [] : children.slice();
      prevChildren = chunks ? [] : children;
      prevChunks = chunks ?? null;
      lastResolveKey = resolveKey;
      pinMasks.clear();
      externalSelectionPins.clear();
      pinnedSelectionAnchor = null;
      selectionDragActive = false;
      measuredBlocks.clear();
      probedFallbackBlocks.clear();
      explicitMarginsByIndex.clear();
      pendingResize = false;
      needsOrderRepair = false;
      for (const s of slots) hideSlot(s);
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
      heights.reset(
        Array.from({ length: count }, (_, i) =>
          estimateHeight((chunks ? chunkedGet(chunks, i) : children[i]) ?? null)
        )
      );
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
      const liveRo = Boolean(
        resizeObserver && hasResizeObserverMeasured && editable.isConnected
      );
      if (!measuredBlocks.has(index) && (!slot?.blockEl || !liveRo)) {
        const nextH = estimateNodeHeight(node);
        if (Math.abs(heights.getHeight(index) - nextH) >= 1) {
          heights.setHeight(index, nextH);
          heightChanged = true;
        }
      }
      if (slot?.blockEl && slot.blockEl.parentNode === editable) {
        patchSlotInPlace(
          slot,
          index,
          node,
          (flags & SLOT_DIRTY_ALL) !== 0,
          resolveKey
        );
      } else if (slot) {
        const el = prepareSlot(slot, index, node);
        insertBeforeOrAppend(el, findNextSlotSibling(index));
        resizeObserver?.observe(el, { box: 'border-box' });
        if (lastResolveKey) syncHolesInSubtree(el, node, lastResolveKey);
      }
      if (batching) {
        if (heightChanged && index + 1 < batchMinHeightChanged) {
          batchMinHeightChanged = index + 1;
        }
      } else {
        if (heightChanged) repositionSlotsFrom(index + 1);
        emitHolesSynced();
      }
    },
    pinBlock: (index, reason) => {
      if (reason === 'selection') externalSelectionPins.add(index);
      pins.pinBlock(index, reason);
      if (index >= 0 && index < getTotalCount() && !blockToSlot.has(index)) {
        syncViewport();
      }
    },
    reconcileRange: (
      start,
      prevEnd,
      nextEnd,
      nextChildren,
      nextChunks,
      resolveKey,
      track
    ) =>
      view.reconcileSpans?.(
        [{ nextEnd, nextStart: start, prevEnd, prevStart: start }],
        nextChildren,
        nextChunks,
        resolveKey,
        track
      ) ?? false,
    reconcileSpans: (
      spans,
      nextChildren,
      nextChunks,
      resolveKey,
      track,
      deferComposingBlock
    ) => {
      const at = (i: number) =>
        nextChunks ? chunkedGet(nextChunks, i) : nextChildren?.[i];
      const prevAt = (i: number) =>
        prevChunks ? chunkedGet(prevChunks, i) : prevChildren[i];
      const compResolved = resolvePinnedKeys(
        pins,
        spans,
        (i) => {
          const el = blockToSlot.get(i)?.blockEl;
          if (el?.__edKey !== undefined) return el.__edKey;
          const n = prevAt(i);
          return n ? resolveKey(n) : undefined;
        },
        at,
        resolveKey
      );
      const compEntries = compResolved?.size
        ? new Map(
            [...compResolved].map(([key, { nextIdx, oldIdx }]) => [
              key,
              { key, nextIdx, slot: blockToSlot.get(oldIdx) },
            ])
          )
        : null;
      const compSlotSet = compEntries
        ? new Set(
            [...compEntries.values()]
              .map((e) => e.slot)
              .filter((s): s is ToroidalSlot => Boolean(s && !s.hidden))
          )
        : null;
      const compByNextIdx = compEntries
        ? new Map([...compEntries.values()].map((e) => [e.nextIdx, e]))
        : null;

      let changed = false;
      let needsSync = false;
      batching = true;
      batchMinHeightChanged = Number.POSITIVE_INFINITY;
      activeCompSlots = compEntries;
      activeCompSlotSet = compSlotSet;
      try {
        for (const span of spans) {
          const oldSpan = span.prevEnd - span.prevStart;
          const newSpan = span.nextEnd - span.nextStart;
          const curStart = span.nextStart;
          let canPatchEqual = oldSpan === newSpan;
          if (canPatchEqual && (compByNextIdx || compSlotSet)) {
            for (let i = span.nextStart; i < span.nextEnd; i += 1) {
              const e = compByNextIdx?.get(i);
              const existing = blockToSlot.get(i);
              if (
                (e?.slot && e.slot.blockIndex !== i) ||
                (existing && compSlotSet?.has(existing) && e?.slot !== existing)
              ) {
                canPatchEqual = false;
                break;
              }
            }
          }
          if (canPatchEqual) {
            for (let i = span.nextStart; i < span.nextEnd; i += 1) {
              if (compByNextIdx?.has(i)) continue;
              const single = at(i);
              if (single) {
                view.patchBlock(i, single, 0, resolveKey);
                changed = true;
              }
            }
          } else {
            const inserted: Descendant[] = [];
            for (let i = span.nextStart; i < span.nextEnd; i += 1) {
              const b = at(i);
              if (b) inserted.push(b);
            }
            view.spliceBlocks?.(curStart, oldSpan, inserted, resolveKey);
            if (track) track.structural = true;
            needsSync = true;
            changed = true;
          }
        }
      } finally {
        batching = false;
        activeCompSlots = null;
        activeCompSlotSet = null;
      }
      if (compResolved) {
        pins.clearPins('composition');
        if (compEntries) {
          for (const e of compEntries.values()) {
            pins.pinBlock(e.nextIdx, 'composition');
            deferComposingBlock?.(e.nextIdx);
            const s = e.slot;
            if (s && !s.hidden && blockToSlot.get(e.nextIdx) !== s) {
              const prevOccupant = blockToSlot.get(e.nextIdx);
              if (prevOccupant && prevOccupant !== s) {
                hideSlot(prevOccupant, true);
              }
              const wasParked = s.blockIndex < 0;
              s.blockIndex = e.nextIdx;
              if (s.blockEl) {
                s.blockEl.__edBlockIdx = e.nextIdx;
                if (wasParked) {
                  const anchor = findNextSlotSibling(e.nextIdx);
                  if (s.blockEl.nextSibling !== anchor) {
                    if (editable.moveBefore) {
                      editable.moveBefore(s.blockEl, anchor);
                    } else {
                      needsOrderRepair = true;
                    }
                  }
                }
              }
              blockToSlot.set(e.nextIdx, s);
              needsSync = true;
            }
          }
        } else {
          repairSlotDomOrder(true);
        }
      }
      view.setPrevSnapshot?.(nextChildren, nextChunks);
      if (needsSync) syncViewport();
      else {
        if (batchMinHeightChanged < Number.POSITIVE_INFINITY) {
          repositionSlotsFrom(batchMinHeightChanged);
        }
        if (changed) emitHolesSynced();
      }
      if (compEntries && !editable.moveBefore) {
        for (const e of compEntries.values()) {
          const el = e.slot?.blockEl;
          if (el && el.nextSibling !== findNextSlotSibling(e.nextIdx)) {
            needsOrderRepair = true;
            break;
          }
        }
      }
      const firstShift = spans.find(
        (s) => s.prevEnd - s.prevStart !== s.nextEnd - s.nextStart
      );
      if (
        firstShift &&
        kitInjectFlags(options?.plugins?.() ?? options?.kit?.()) & 1
      ) {
        const minShift = firstShift.nextEnd;
        for (const [idx, slot] of blockToSlot) {
          if (
            idx < minShift ||
            !slot.blockEl ||
            slot.blockEl.parentNode !== editable ||
            pins.isPinned(idx, 'composition')
          ) {
            continue;
          }
          const node = at(idx);
          if (!node) continue;
          const prevEl = slot.blockEl;
          const nextEl = patchElementInPlace(
            prevEl,
            prevEl.__edNode,
            node,
            [idx],
            resolveKey,
            undefined,
            true,
            true
          );
          if (nextEl !== prevEl) {
            resizeObserver?.unobserve(prevEl);
            wrapperToSlot.delete(prevEl);
            const fallbackRect = rectForIndex(idx);
            applySlotPosition(
              nextEl,
              slot.lastY >= 0 ? slot.lastY : fallbackRect.top,
              slot.lastY >= 0 ? slot.lastLeft : fallbackRect.left,
              slot.lastY >= 0 ? slot.lastWidth : fallbackRect.width
            );
            wrapperToSlot.set(nextEl, slot);
            resizeObserver?.observe(nextEl, { box: 'border-box' });
            syncSlotElementAttrs(nextEl, idx);
            slot.blockEl = nextEl;
          }
          nextEl.__edBlockIdx = idx;
        }
      }
      return changed;
    },
    runUpdate: (fn) => scheduler.runUpdate(fn),
    scrollTo: (scrollTop) => {
      const zoom = activePlacer ? resolveEditableZoom() : 1;
      if (isWindowScrollMode()) {
        const win = doc.defaultView;
        if (win) {
          const top = Math.max(
            0,
            (editable.getBoundingClientRect?.().top ?? 0) +
              win.scrollY +
              scrollTop * zoom
          );
          win.scrollTo({ behavior: 'instant' as ScrollBehavior, top });
        }
      } else if (scrollEl) {
        if (activePlacer && scrollEl !== editable) {
          const edRect = editable.getBoundingClientRect?.();
          const scRect = scrollEl.getBoundingClientRect?.();
          if (edRect && scRect && (scRect.height > 0 || edRect.height > 0)) {
            const edOffset = edRect.top - scRect.top + scrollEl.scrollTop;
            scrollEl.scrollTop = Math.max(0, edOffset + scrollTop * zoom);
          } else {
            scrollEl.scrollTop = scrollTop * zoom;
          }
        } else {
          scrollEl.scrollTop = scrollTop;
        }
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
      const headSlot =
        deleteCount >= 1 && inserted.length >= 1
          ? blockToSlot.get(index)
          : undefined;
      const headInsertedKey =
        inserted.length >= 1 && resolveKey
          ? resolveKey(inserted[0])
          : undefined;
      const canPatchHead = Boolean(
        headSlot &&
        !headSlot.hidden &&
        !activeCompSlotSet?.has(headSlot) &&
        !(
          headInsertedKey !== undefined && activeCompSlots?.has(headInsertedKey)
        ) &&
        headSlot.blockEl?.__edNode &&
        isElementNode(headSlot.blockEl.__edNode) &&
        isElementNode(inserted[0]) &&
        headSlot.blockEl.__edNode.type === inserted[0].type
      );
      const prevHeadH =
        canPatchHead && measuredBlocks.has(index)
          ? heights.getHeight(index)
          : undefined;
      heights.splice(
        index,
        deleteCount,
        inserted.map((n, i) =>
          i === 0 && prevHeadH !== undefined ? prevHeadH : estimateNodeHeight(n)
        ),
        inserted
      );

      pins.shiftPins(index, deleteCount, inserted.length);

      const shiftSet = (set: Set<number>, keepIndex: boolean) => {
        if (set.size === 0) return;
        const next: number[] = [];
        for (const idx of set) {
          if (idx < index || (keepIndex && idx === index)) next.push(idx);
          else if (idx >= index + deleteCount) next.push(idx + delta);
        }
        set.clear();
        for (const idx of next) set.add(idx);
      };
      shiftSet(externalSelectionPins, false);
      if (pinnedSelectionAnchor !== null) {
        if (
          pinnedSelectionAnchor >= index &&
          pinnedSelectionAnchor < index + deleteCount
        ) {
          pinnedSelectionAnchor = null;
        } else if (pinnedSelectionAnchor >= index + deleteCount) {
          pinnedSelectionAnchor += delta;
        }
      }
      shiftSet(measuredBlocks, canPatchHead);
      shiftSet(probedFallbackBlocks, false);
      if (explicitMarginsByIndex.size > 0) {
        const shifted = new Map<
          number,
          Readonly<{ marginBottom: number; marginTop: number }>
        >();
        for (const [idx, m] of explicitMarginsByIndex) {
          if (idx < index || (canPatchHead && idx === index)) {
            shifted.set(idx, m);
          } else if (idx >= index + deleteCount) {
            shifted.set(idx + delta, m);
          }
        }
        explicitMarginsByIndex.clear();
        for (const [idx, m] of shifted) explicitMarginsByIndex.set(idx, m);
      }

      const toKeep: ToroidalSlot[] = [];
      for (const s of slots) {
        if (s.hidden || s.blockIndex < 0) continue;
        if (s.blockIndex < index) {
          toKeep.push(s);
        } else if (s === headSlot && canPatchHead && s.blockEl) {
          patchSlotInPlace(s, index, inserted[0], false, resolveKey);
          toKeep.push(s);
        } else if (s.blockIndex >= index + deleteCount) {
          s.blockIndex += delta;
          if (s.blockEl) {
            s.blockEl.__edBlockIdx = s.blockIndex;
          }
          toKeep.push(s);
        } else if (activeCompSlotSet?.has(s)) {
          const key = s.blockEl?.__edKey;
          let placed = false;
          if (key !== undefined && resolveKey) {
            for (let k = 0; k < inserted.length; k += 1) {
              if (resolveKey(inserted[k]) === key) {
                s.blockIndex = index + k;
                if (s.blockEl) s.blockEl.__edBlockIdx = s.blockIndex;
                toKeep.push(s);
                placed = true;
                break;
              }
            }
          }
          if (!placed) s.blockIndex = -1;
        } else {
          hideSlot(s, true);
        }
      }
      blockToSlot.clear();
      for (const s of toKeep) blockToSlot.set(s.blockIndex, s);
      if (!batching) syncViewport();
    },
    unpinBlock: (index, reason) => {
      if (reason === 'selection') externalSelectionPins.delete(index);
      const wasPinned = (pinMasks.get(index) ?? 0) !== 0;
      pins.unpinBlock(index, reason);
      if (reason === 'composition') repairSlotDomOrder(true);
      if (wasPinned && !pinMasks.get(index) && blockToSlot.has(index)) {
        syncViewport();
      }
    },
    updateBlockHeight: (index, node) => {
      if (!measuredBlocks.has(index)) {
        heights.setHeight(index, estimateHeight(node));
      }
    },
    updateViewportOptions: (patch) => {
      let changed = false;
      if ('estimatedBlockSize' in patch) {
        const nextEst =
          typeof patch.estimatedBlockSize === 'number' &&
          patch.estimatedBlockSize > 0
            ? patch.estimatedBlockSize
            : undefined;
        if (nextEst !== defaultEst) {
          defaultEst = nextEst;
          const total = getTotalCount();
          if (total > 0) {
            heights.reset(
              Array.from({ length: total }, (_, i) =>
                measuredBlocks.has(i)
                  ? heights.getHeight(i)
                  : estimateHeight(getBlockAt(i))
              )
            );
          }
          changed = true;
        }
      }
      if (patch.overscan !== undefined) {
        const nextOverscan = Math.max(0, patch.overscan);
        if (nextOverscan !== overscan) {
          overscan = nextOverscan;
          changed = true;
        }
      }
      if ('viewportHeightPx' in patch) {
        const nextExplicit = patch.viewportHeightPx !== undefined;
        const nextVh = patch.viewportHeightPx ?? 600;
        if (
          nextExplicit !== hasExplicitViewportHeight ||
          nextVh !== viewportHeightPx
        ) {
          hasExplicitViewportHeight = nextExplicit;
          viewportHeightPx = nextVh;
          changed = true;
        }
      }
      if (changed) syncViewport();
    },
  };
  return view;
}

/** Returns the mount option enabling toroidal DOM virtualization. */
export function toroidal() {
  return {
    toroidal: createToroidalSlotView,
    virtualize: true,
  } as const;
}
