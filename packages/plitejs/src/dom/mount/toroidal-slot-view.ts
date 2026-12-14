import type { Descendant, Element, Text } from '../../interfaces';
import { FenwickHeights } from './fenwick-heights';
import {
  createBlockElementFromHtml,
  escapeHtmlText,
  renderBlockHtml,
  sanitizeTag,
} from './html-render';
import {
  type DOMSpec,
  type MountedBlockSlotView,
  type MountedBlockSlotViewFactory,
  type MountedWidgetHoleHooks,
  type EditorDomElement,
  SLOT_DIRTY_ALL,
  SLOT_DIRTY_ATTRS,
  SLOT_DIRTY_LAYOUT,
  SLOT_DIRTY_NONE,
  SLOT_DIRTY_TEXT,
  SLOT_DIRTY_WIDGET,
  type SlotPinReason,
} from './types';
import {
  createWrapOracle,
  type WrapOracle,
  type WrapOracleMetrics,
} from './wrap-oracle';

export interface ToroidalSlotViewOptions {
  readonly contentWidthPx?: number;
  readonly overscan?: number;
  readonly poolSize?: number;
  readonly scrollContainer?: HTMLElement | null;
  readonly viewportHeightPx?: number;
  readonly wrapMetrics?: WrapOracleMetrics;
  readonly wrapOracle?: WrapOracle;
}

export interface ToroidalBlockSlotView extends MountedBlockSlotView {
  readonly getPoolSize: () => number;
  readonly getTotalHeight: () => number;
  readonly heights: FenwickHeights;
  readonly isBlockPinned: (index: number) => boolean;
  readonly syncViewport: (scrollTop?: number, viewportHeight?: number) => void;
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

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

const hasTextMarks = (leaf: Text): boolean => {
  for (const k in leaf) {
    if (k !== 'text' && (leaf as Record<string, unknown>)[k] !== undefined) {
      return true;
    }
  }

  return false;
};

interface ToroidalSlot {
  blockEl: EditorDomElement | null;
  blockIndex: number;
  contentDOM: HTMLElement | null;
  dirtyFlags: number;
  hidden: boolean;
  isWidget: boolean;
  lastY: number;
  node: Descendant | null;
  readonly slotId: number;
  readonly wrapper: HTMLDivElement;
}

const resolveScrollContainer = (
  editable: HTMLElement,
  explicit?: HTMLElement | null
): HTMLElement | null => {
  if (explicit) return explicit;
  let cur = editable.parentElement;

  while (cur) {
    const view = cur.ownerDocument.defaultView;
    const style = view?.getComputedStyle?.(cur);
    const ov = style?.overflowY ?? cur.style.overflowY ?? cur.style.overflow;

    if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') {
      return cur;
    }
    cur = cur.parentElement;
  }

  return editable.parentElement;
};

const EMPTY_MARKS: Readonly<Record<string, unknown>> = Object.freeze({});

const isBareLeafSpec = (
  domSpec: DOMSpec | undefined,
  leaf: Text,
  blockIdx: number
): boolean => {
  if (!domSpec?.leaf) return true;
  const spec = domSpec.leaf(EMPTY_MARKS, leaf, [blockIdx, 0]);

  return (
    (!spec.tags || spec.tags.length === 0) &&
    !spec.attrs &&
    !spec.className &&
    !spec.style
  );
};

const hasOnlyCanonicalNodeAttr = (el: HTMLElement): boolean =>
  el.attributes.length === 1 &&
  el.getAttribute('data-editor-node') === 'element';

const isWidgetNode = (
  node: Descendant,
  index: number,
  domSpec?: DOMSpec,
  widgetHooks?: MountedWidgetHoleHooks
): boolean => {
  if (widgetHooks?.isWidgetBlock?.(node, index)) return true;
  if (domSpec?.element && isEl(node)) {
    return domSpec.element(node, [index]).widget === true;
  }

  return false;
};

const resolveSimpleTag = (
  node: Descendant,
  index: number,
  domSpec?: DOMSpec
): string | null => {
  if (!isEl(node)) return null;
  if (domSpec?.element) {
    const spec = domSpec.element(node, [index]);

    if (
      spec.attrs ||
      spec.className ||
      spec.style ||
      spec.wrappers?.length ||
      spec.void ||
      spec.widget
    ) {
      return null;
    }

    return sanitizeTag(spec.tag, 'p');
  }
  const t = (node as Record<string, unknown>).type;

  if (t === 'paragraph' || t === 'p' || t === undefined) return 'p';
  if (t === 'blockquote') return 'blockquote';
  if (t === 'heading') {
    const lvl = Math.min(
      6,
      Math.max(1, Number((node as Record<string, unknown>).level) || 1)
    );

    return `h${lvl}`;
  }

  return null;
};

/**
 * Zero-detach toroidal `translate3d` virtualized slot view with:
 * - Fixed persistent slot ring (zero DOM detach/re-attach during scroll, zero spacer divs)
 * - `Float64Array` Fenwick tree heights (`O(log N)` offsetOf / binary-lifted indexAt / setHeight)
 * - Pretext-style off-DOM Canvas `measureText` wrap oracle (zero sync layout reads)
 * - Passive batched `ResizeObserver` height correction with upward-scroll `scrollTop` anchor compensation
 * - Strict pinning for active selection, IME composition, and hosted `contentDOM` widget slots
 */
export const createToroidalSlotView = (
  options: ToroidalSlotViewOptions = {}
): MountedBlockSlotViewFactory => {
  const overscan = Math.max(2, options.overscan ?? 8);
  const initialPoolSize = Math.max(0, options.poolSize ?? 0);

  return (
    editable: HTMLElement,
    domSpec?: DOMSpec,
    widgetHooks?: MountedWidgetHoleHooks
  ): ToroidalBlockSlotView => {
    const doc = editable.ownerDocument;
    const heights = new FenwickHeights(256);
    const wrapOracle: WrapOracle =
      options.wrapOracle ?? createWrapOracle(options.wrapMetrics);

    let scrollEl: HTMLElement | null = options.scrollContainer ?? null;
    let contentWidthPx = options.contentWidthPx ?? 720;
    let viewportHeightPx = options.viewportHeightPx ?? 600;
    let currentChildren: readonly Descendant[] = [];
    let childrenProvider: (() => readonly Descendant[]) | null = null;
    let lastMinHeight = '';
    let attached = false;
    let destroyed = false;

    const getLiveChildren = (): readonly Descendant[] =>
      childrenProvider ? childrenProvider() : currentChildren;

    const slots: ToroidalSlot[] = [];
    const blockToSlot = new Map<number, ToroidalSlot>();
    const wrapperToSlot = new WeakMap<Element | HTMLElement, ToroidalSlot>();
    const pinMasks = new Map<number, number>();
    const viewportListeners = new Set<() => void>();
    let visStart = 0;
    let visEnd = -1;
    let nextSlotId = 0;

    const emitViewportChange = (): void => {
      if (viewportListeners.size === 0) return;
      for (const listener of viewportListeners) {
        listener();
      }
    };

    // FastDomNode dirty-checked style writers.
    const setEditableMinHeight = (px: number): void => {
      const next = `${Math.ceil(px)}px`;

      if (next !== lastMinHeight) {
        lastMinHeight = next;
        editable.style.minHeight = next;
      }
    };

    const setSlotTransform = (slot: ToroidalSlot, y: number): void => {
      const rounded = Math.round(y);

      if (slot.lastY !== rounded) {
        slot.lastY = rounded;
        slot.wrapper.style.transform = `translate3d(0, ${rounded}px, 0)`;
      }
    };

    const setSlotHidden = (slot: ToroidalSlot, hidden: boolean): void => {
      if (slot.hidden === hidden) return;
      slot.hidden = hidden;
      if (hidden) {
        slot.wrapper.style.visibility = 'hidden';
        slot.wrapper.setAttribute('aria-hidden', 'true');
        setSlotTransform(slot, -99_999);
      } else {
        slot.wrapper.style.visibility = '';
        slot.wrapper.removeAttribute('aria-hidden');
      }
    };

    const isBlockPinned = (index: number): boolean =>
      (pinMasks.get(index) ?? 0) !== 0;

    const addPin = (index: number, reason: SlotPinReason): void => {
      if (index < 0) return;
      const bit = pinBit(reason);
      const prev = pinMasks.get(index) ?? 0;

      if ((prev & bit) === 0) {
        pinMasks.set(index, prev | bit);
      }
    };

    const removePin = (index: number, reason: SlotPinReason): void => {
      const prev = pinMasks.get(index);

      if (!prev) return;
      const next = prev & ~pinBit(reason);

      if (next === 0) pinMasks.delete(index);
      else pinMasks.set(index, next);
    };

    const clearPins = (reason: SlotPinReason): void => {
      const bit = pinBit(reason);

      for (const [idx, mask] of pinMasks) {
        const next = mask & ~bit;

        if (next === 0) pinMasks.delete(idx);
        else pinMasks.set(idx, next);
      }
    };

    // Passive batched ResizeObserver for layout-free height measurement + upward anchor compensation.
    let resizeObserver: ResizeObserver | null = null;

    const handleResizeEntries = (
      entries: readonly ResizeObserverEntry[]
    ): void => {
      if (destroyed || currentChildren.length === 0) return;
      const scrollTop = scrollEl ? scrollEl.scrollTop : 0;
      const anchorIdx = heights.indexAt(scrollTop);
      let anyChanged = false;
      let aboveAnchorDelta = 0;

      for (const entry of entries) {
        const slot = wrapperToSlot.get(entry.target as HTMLElement);

        if (!slot || slot.hidden || slot.blockIndex < 0) continue;
        const borderSize = entry.borderBoxSize?.[0]?.blockSize;
        const measured =
          borderSize && borderSize > 0
            ? borderSize
            : (entry.contentRect?.height ?? 0);

        if (measured <= 0) continue;
        const delta = heights.setHeight(slot.blockIndex, measured, 0.5);

        if (delta !== 0) {
          anyChanged = true;
          if (scrollTop > 0 && slot.blockIndex < anchorIdx) {
            aboveAnchorDelta += delta;
          }
        }
      }

      if (!anyChanged) return;
      setEditableMinHeight(heights.totalHeight);
      if (aboveAnchorDelta !== 0 && scrollEl) {
        scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + aboveAnchorDelta);
      }
      repositionActiveSlots();
    };

    const ensureResizeObserver = (): void => {
      const ResizeObserverCtor = globalThis.ResizeObserver;

      if (resizeObserver || typeof ResizeObserverCtor !== 'function') return;
      resizeObserver = new ResizeObserverCtor((entries) => {
        handleResizeEntries(entries);
      });
    };

    const createPersistentSlot = (): ToroidalSlot => {
      const wrapper = doc.createElement('div');

      wrapper.setAttribute('data-editor-slot', 'true');
      wrapper.style.position = 'absolute';
      wrapper.style.top = '0';
      wrapper.style.left = '0';
      wrapper.style.right = '0';
      wrapper.style.willChange = 'transform';

      const slotId = nextSlotId;

      nextSlotId += 1;

      const slot: ToroidalSlot = {
        blockEl: null,
        blockIndex: -1,
        contentDOM: null,
        dirtyFlags: SLOT_DIRTY_NONE,
        hidden: true,
        isWidget: false,
        lastY: -99_999,
        node: null,
        slotId,
        wrapper,
      };

      wrapper.style.visibility = 'hidden';
      wrapper.setAttribute('aria-hidden', 'true');
      wrapper.style.transform = 'translate3d(0, -99999px, 0)';
      wrapperToSlot.set(wrapper, slot);
      slots.push(slot);
      editable.appendChild(wrapper);
      ensureResizeObserver();
      resizeObserver?.observe(wrapper);

      return slot;
    };

    const unmountWidgetOnSlot = (slot: ToroidalSlot): void => {
      if (!slot.isWidget || !slot.blockEl || !slot.node) return;
      const idx = slot.blockIndex;
      const el = slot.blockEl;
      const { node } = slot;

      slot.isWidget = false;
      slot.contentDOM = null;
      el.__edIsWidget = false;
      el.__edContentRoot = undefined;
      if (idx >= 0) removePin(idx, 'widget');
      widgetHooks?.onUnmountWidgetSlot?.({
        blockIndex: idx,
        element: el,
        node,
      });
    };

    const renderNodeIntoSlot = (
      slot: ToroidalSlot,
      index: number,
      node: Descendant,
      dirtyFlags: number
    ): void => {
      const nextIsWidget = isWidgetNode(node, index, domSpec, widgetHooks);

      // Update existing widget slot in place without tearing down its portal host.
      if (
        slot.isWidget &&
        nextIsWidget &&
        slot.blockIndex === index &&
        slot.blockEl
      ) {
        slot.node = node;
        slot.blockEl.__edNode = node;
        slot.blockEl.__edBlockIdx = index;
        slot.blockEl.__edDirtyFlags = dirtyFlags;
        slot.dirtyFlags = SLOT_DIRTY_NONE;
        widgetHooks?.onUpdateWidgetSlot?.({
          blockIndex: index,
          contentDOM: slot.contentDOM,
          dirtyFlags,
          element: slot.blockEl,
          node,
        });

        return;
      }

      if (slot.isWidget) {
        unmountWidgetOnSlot(slot);
      }

      // Fast in-place recycle/patch when tag matches a simple non-widget text block
      // and existing element carries no stale attrs/class/style: zero child DOM detach/re-attach!
      const simpleTag = !nextIsWidget
        ? resolveSimpleTag(node, index, domSpec)
        : null;

      if (
        simpleTag !== null &&
        slot.blockEl &&
        slot.blockEl.tagName.toLowerCase() === simpleTag &&
        hasOnlyCanonicalNodeAttr(slot.blockEl) &&
        isEl(node) &&
        node.children.length === 1 &&
        isTx(node.children[0]) &&
        !hasTextMarks(node.children[0]) &&
        isBareLeafSpec(domSpec, node.children[0], index)
      ) {
        const leaf = node.children[0];
        const el = slot.blockEl;

        if (leaf.text.length > 0) {
          const existingText =
            el.childNodes.length === 1 && el.firstChild?.nodeType === 3
              ? (el.firstChild as globalThis.Text)
              : null;

          if (existingText) {
            if (existingText.data !== leaf.text) {
              existingText.data = leaf.text;
            }
            el.__edTextNode = existingText;
          } else {
            el.innerHTML = escapeHtmlText(leaf.text);
            el.__edTextNode =
              el.firstChild?.nodeType === 3
                ? (el.firstChild as globalThis.Text)
                : undefined;
          }
        } else {
          el.innerHTML = '<br data-editor-break="true">';
          el.__edTextNode = undefined;
        }
        el.__edBlockIdx = index;
        el.__edNode = node;
        el.__edDirtyFlags = SLOT_DIRTY_NONE;
        slot.node = node;
        slot.dirtyFlags = SLOT_DIRTY_NONE;

        return;
      }

      // General block mount inside persistent slot wrapper (wrapper itself never detaches).
      if (
        !nextIsWidget &&
        slot.blockEl &&
        simpleTag !== null &&
        slot.blockEl.tagName.toLowerCase() === simpleTag &&
        hasOnlyCanonicalNodeAttr(slot.blockEl)
      ) {
        const fullHtml = renderBlockHtml(node, index, domSpec);
        const openEnd = fullHtml.indexOf('>');
        const closeStart = fullHtml.lastIndexOf('</');

        if (openEnd > 0 && closeStart > openEnd) {
          slot.blockEl.innerHTML = fullHtml.slice(openEnd + 1, closeStart);
          slot.blockEl.__edBlockIdx = index;
          slot.blockEl.__edNode = node;
          slot.blockEl.__edTextNode = undefined;
          slot.blockEl.__edDirtyFlags = SLOT_DIRTY_NONE;
          slot.node = node;
          slot.dirtyFlags = SLOT_DIRTY_NONE;

          return;
        }
      }

      const nextEl = createBlockElementFromHtml(doc, node, index, domSpec);

      nextEl.__edBlockIdx = index;
      nextEl.__edNode = node;
      nextEl.__edDirtyFlags = dirtyFlags;
      if (slot.blockEl) {
        slot.blockEl.replaceWith(nextEl);
      } else {
        slot.wrapper.appendChild(nextEl);
      }
      slot.blockEl = nextEl;
      slot.node = node;
      slot.dirtyFlags = SLOT_DIRTY_NONE;

      if (nextIsWidget) {
        const hole =
          (nextEl.querySelector(
            '[data-editor-content-dom="true"]'
          ) as HTMLElement | null) ?? nextEl;

        slot.isWidget = true;
        slot.contentDOM = hole;
        nextEl.__edIsWidget = true;
        const customHole = widgetHooks?.onMountWidgetSlot?.({
          blockIndex: index,
          contentDOM: hole,
          dirtyFlags: dirtyFlags | SLOT_DIRTY_WIDGET,
          element: nextEl,
          node,
        });

        if (customHole) {
          slot.contentDOM = customHole;
          nextEl.__edContentRoot = customHole;
        } else if (hole !== nextEl) {
          nextEl.__edContentRoot = hole;
        }
      }
    };

    const assignSlot = (
      slot: ToroidalSlot,
      index: number,
      node: Descendant,
      dirtyFlags: number
    ): void => {
      if (slot.blockIndex >= 0 && slot.blockIndex !== index) {
        blockToSlot.delete(slot.blockIndex);
      }
      slot.blockIndex = index;
      slot.dirtyFlags = dirtyFlags;
      blockToSlot.set(index, slot);
      renderNodeIntoSlot(slot, index, node, dirtyFlags);
      setSlotHidden(slot, false);
      setSlotTransform(slot, heights.offsetOf(index));
    };

    const hideSlot = (slot: ToroidalSlot): void => {
      if (slot.isWidget) {
        unmountWidgetOnSlot(slot);
      }
      if (slot.blockIndex >= 0) {
        blockToSlot.delete(slot.blockIndex);
      }
      slot.blockIndex = -1;
      slot.node = null;
      slot.dirtyFlags = SLOT_DIRTY_NONE;
      setSlotHidden(slot, true);
    };

    const isSlotActiveOrPinned = (slot: ToroidalSlot): boolean => {
      if (isBlockPinned(slot.blockIndex)) return true;
      if (slot.isWidget) {
        const active = doc.activeElement;

        if (active && active !== editable && slot.wrapper.contains(active)) {
          return true;
        }
      }

      return false;
    };

    const acquireRecyclableSlot = (
      keepStart: number,
      keepEnd: number
    ): ToroidalSlot => {
      // 1. Prefer an already-hidden idle slot in the pool.
      for (const slot of slots) {
        if (slot.blockIndex < 0) return slot;
      }
      // 2. Recycle an off-screen unpinned slot (strictly never evict visible or pinned slots).
      let best: ToroidalSlot | null = null;
      let bestDist = -1;
      const mid = (keepStart + keepEnd) * 0.5;

      for (const s of slots) {
        const idx = s.blockIndex;

        if (idx >= keepStart && idx <= keepEnd) continue;
        if (isSlotActiveOrPinned(s)) continue;
        const dist = Math.abs(idx - mid);

        if (dist > bestDist) {
          bestDist = dist;
          best = s;
        }
      }
      if (best) return best;

      // 3. Grow pool by one persistent slot if all existing slots are visible or pinned.
      return createPersistentSlot();
    };

    const repositionActiveSlots = (): void => {
      for (const slot of slots) {
        if (!slot.hidden && slot.blockIndex >= 0) {
          setSlotTransform(slot, heights.offsetOf(slot.blockIndex));
        }
      }
    };

    const readViewport = (
      explicitScrollTop?: number,
      explicitViewportHeight?: number
    ): readonly [number, number] => {
      const st =
        explicitScrollTop !== undefined
          ? explicitScrollTop
          : scrollEl
            ? scrollEl.scrollTop
            : 0;
      const vh =
        explicitViewportHeight !== undefined
          ? explicitViewportHeight
          : scrollEl && scrollEl.clientHeight > 0
            ? scrollEl.clientHeight
            : viewportHeightPx;

      if (vh > 0) viewportHeightPx = vh;
      const cw =
        scrollEl && scrollEl.clientWidth > 0
          ? scrollEl.clientWidth
          : editable.clientWidth > 0
            ? editable.clientWidth
            : contentWidthPx;

      if (cw > 0) contentWidthPx = cw;

      return [Math.max(0, st), Math.max(100, vh)];
    };

    const syncViewport = (
      explicitScrollTop?: number,
      explicitViewportHeight?: number
    ): void => {
      if (destroyed) return;
      const liveChildren = getLiveChildren();
      const total = liveChildren.length;

      if (total === 0) {
        for (const slot of slots) hideSlot(slot);
        visStart = 0;
        visEnd = -1;
        setEditableMinHeight(0);

        return;
      }

      const [scrollTop, vh] = readViewport(
        explicitScrollTop,
        explicitViewportHeight
      );
      const rawStart = heights.indexAt(scrollTop);
      const rawEnd = heights.indexAt(scrollTop + vh);
      const start = Math.max(0, rawStart - overscan);
      const end = Math.min(total - 1, rawEnd + overscan);

      const prevStart = visStart;
      const prevEnd = visEnd;
      let recycled = false;

      visStart = start;
      visEnd = end;

      // Release off-screen unpinned slots back to idle (zero DOM detach!) BEFORE assigning new ones.
      for (const s of slots) {
        const idx = s.blockIndex;

        if (idx < 0) continue;
        if ((idx < start || idx > end) && !isSlotActiveOrPinned(s)) {
          hideSlot(s);
          recycled = true;
        }
      }

      // Ensure every block in [start, end] is mounted in a slot.
      for (let idx = start; idx <= end; idx += 1) {
        const existing = blockToSlot.get(idx);

        if (existing) {
          setSlotHidden(existing, false);
          setSlotTransform(existing, heights.offsetOf(idx));
        } else {
          const slot = acquireRecyclableSlot(start, end);

          assignSlot(slot, idx, liveChildren[idx], SLOT_DIRTY_ALL);
          recycled = true;
        }
      }

      // Ensure every pinned block (selection / composition / widget) stays mounted & positioned.
      for (const [pinnedIdx] of pinMasks) {
        if (pinnedIdx < 0 || pinnedIdx >= total) continue;
        const existing = blockToSlot.get(pinnedIdx);

        if (existing) {
          setSlotHidden(existing, false);
          setSlotTransform(existing, heights.offsetOf(pinnedIdx));
        } else {
          const slot = acquireRecyclableSlot(start, end);

          assignSlot(slot, pinnedIdx, liveChildren[pinnedIdx], SLOT_DIRTY_ALL);
          recycled = true;
        }
      }

      setEditableMinHeight(heights.totalHeight);
      if (recycled || prevStart !== visStart || prevEnd !== visEnd) {
        emitViewportChange();
      }
    };

    const handleScroll = (): void => {
      syncViewport();
    };

    const attach = (
      _editable: HTMLElement,
      explicitScroll?: HTMLElement | null
    ): void => {
      if (attached || destroyed) return;
      attached = true;
      editable.style.position = 'relative';
      scrollEl = resolveScrollContainer(
        editable,
        explicitScroll ?? options.scrollContainer
      );
      if (scrollEl) {
        scrollEl.addEventListener('scroll', handleScroll, { passive: true });
      }
      if (initialPoolSize > 0) {
        while (slots.length < initialPoolSize) {
          createPersistentSlot();
        }
      }
      syncViewport();
    };

    const ensureBlockMounted = (index: number): EditorDomElement | null => {
      const liveChildren = getLiveChildren();

      if (destroyed || index < 0 || index >= liveChildren.length) {
        return null;
      }
      const existing = blockToSlot.get(index);

      if (existing?.blockEl) {
        setSlotHidden(existing, false);
        setSlotTransform(existing, heights.offsetOf(index));

        return existing.blockEl;
      }
      const slot = acquireRecyclableSlot(visStart, visEnd);

      assignSlot(slot, index, liveChildren[index], SLOT_DIRTY_ALL);

      return slot.blockEl;
    };

    const mountAll = (children: readonly Descendant[]): void => {
      if (destroyed) return;
      // Unmount existing widget slots cleanly before full remount.
      for (const slot of slots) {
        hideSlot(slot);
      }
      currentChildren = children;
      const cw = contentWidthPx;

      heights.reset(children.length, (i) =>
        wrapOracle.estimateBlockHeight(children[i], cw)
      );
      editable.style.position = 'relative';
      setEditableMinHeight(heights.totalHeight);
      syncViewport();
    };

    const patchBlock = (
      index: number,
      node: Descendant,
      dirtyFlags = SLOT_DIRTY_TEXT | SLOT_DIRTY_ATTRS | SLOT_DIRTY_LAYOUT
    ): void => {
      const liveLen = getLiveChildren().length;

      if (destroyed || index < 0 || index >= liveLen) return;
      if (!childrenProvider) {
        const nextList = currentChildren.slice();

        nextList[index] = node;
        currentChildren = nextList;
      }

      const estH = wrapOracle.estimateBlockHeight(node, contentWidthPx);
      const delta = heights.setHeight(index, estH, 0.5);
      const slot = blockToSlot.get(index);

      if (slot) {
        renderNodeIntoSlot(slot, index, node, dirtyFlags);
      }
      if (delta !== 0) {
        setEditableMinHeight(heights.totalHeight);
        repositionActiveSlots();
      }
    };

    const spliceBlocks = (
      index: number,
      deleteCount: number,
      inserted: readonly Descendant[]
    ): void => {
      if (destroyed) return;
      const baseLen = heights.count;
      const start = Math.max(0, Math.min(index, baseLen));
      const del = Math.max(0, Math.min(deleteCount, baseLen - start));
      const shift = inserted.length - del;

      if (!childrenProvider) {
        const nextChildren = currentChildren.slice();

        nextChildren.splice(start, del, ...inserted);
        currentChildren = nextChildren;
      }

      // Estimate heights for inserted blocks and sync Fenwick tree strictly with children.length.
      const insHeights = new Array<number>(inserted.length);

      for (let i = 0; i < inserted.length; i += 1) {
        insHeights[i] = wrapOracle.estimateBlockHeight(
          inserted[i],
          contentWidthPx
        );
      }
      heights.splice(start, del, insHeights);

      // Release deleted slots FIRST so widget unmounts clear old pin indices before remapping.
      blockToSlot.clear();
      for (const s of slots) {
        const bIdx = s.blockIndex;

        if (bIdx >= start && bIdx < start + del) {
          hideSlot(s);
        }
      }

      // Remap surviving pin masks.
      if (pinMasks.size > 0) {
        const nextPins = new Map<number, number>();

        for (const [pIdx, mask] of pinMasks) {
          if (pIdx < start) {
            nextPins.set(pIdx, mask);
          } else if (pIdx >= start + del) {
            nextPins.set(pIdx + shift, mask);
          }
        }
        pinMasks.clear();
        for (const [k, v] of nextPins) pinMasks.set(k, v);
      }

      // Shift surviving tail slot indices and rebuild blockToSlot map.
      for (const s of slots) {
        const bIdx = s.blockIndex;

        if (bIdx < 0) continue;
        const nextIdx = bIdx >= start + del ? bIdx + shift : bIdx;

        s.blockIndex = nextIdx;
        if (s.blockEl) s.blockEl.__edBlockIdx = nextIdx;
        blockToSlot.set(nextIdx, s);
      }

      setEditableMinHeight(heights.totalHeight);
      syncViewport();
    };

    const destroy = (): void => {
      if (destroyed) return;
      destroyed = true;
      if (scrollEl) {
        scrollEl.removeEventListener('scroll', handleScroll);
        scrollEl = null;
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      for (const slot of slots) {
        if (slot.isWidget) {
          unmountWidgetOnSlot(slot);
        }
      }
      slots.length = 0;
      blockToSlot.clear();
      pinMasks.clear();
      viewportListeners.clear();
      currentChildren = [];
      editable.style.minHeight = '';
      editable.style.position = '';
      editable.replaceChildren();
    };

    return {
      attach,
      clearPins,
      destroy,
      ensureBlockMounted,
      getBlockElement: (index: number) =>
        blockToSlot.get(index)?.blockEl ?? null,
      getBlockIndex: (el: HTMLElement): number => {
        const ext = el as EditorDomElement;

        if (ext.__edBlockIdx !== undefined) return ext.__edBlockIdx;
        const parentSlot = el.parentElement
          ? wrapperToSlot.get(el.parentElement)
          : undefined;

        return parentSlot ? parentSlot.blockIndex : -1;
      },
      getMountedBlockRange: () =>
        visEnd >= visStart ? { end: visEnd, start: visStart } : null,
      getMountedCount: () => blockToSlot.size,
      getPoolSize: () => slots.length,
      getTotalCount: () => getLiveChildren().length,
      getTotalHeight: () => heights.totalHeight,
      heights,
      isBlockPinned,
      isVirtualized: true,
      mountAll,
      onViewportChange: (listener: () => void) => {
        viewportListeners.add(listener);

        return () => {
          viewportListeners.delete(listener);
        };
      },
      patchBlock,
      pinBlock: (index: number, reason: SlotPinReason) => {
        addPin(index, reason);
        ensureBlockMounted(index);
      },
      setChildrenProvider: (getChildren: () => readonly Descendant[]) => {
        childrenProvider = getChildren;
      },
      spliceBlocks,
      syncViewport,
      unpinBlock: (index: number, reason: SlotPinReason) => {
        removePin(index, reason);
      },
    };
  };
};
