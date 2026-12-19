import {
  claimViewCaret,
  type Descendant,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  hasPeerViews,
  holdsViewCaret,
  isDocumentSession,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathEquals,
  type Point,
  registerMountedView as registerCoreMountedView,
  resolveParkedViewCaret,
  type Selection,
  setEditorViewState,
  subscribeEditorViewState,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { clearViewLocalPort, setViewLocalPort } from '../core/editor-view';
import { attachBrowserHandle } from './browser-handle';
import {
  attachDragRuntime,
  clearDropIndicators,
  type DOMDragPortApi,
  type DropIndicator,
  getAllMountedViews,
  getLastFocusedViewForEditor,
  getMountedViewsForEditor,
  type MountedViewEntry,
  publishDropIndicator,
  readDropIndicator,
  registerMountedView,
  setLastFocusedMountedView,
  subscribeDropIndicator,
} from './drag-runtime';
import { createForeignSurfaceRegistry } from './foreign-surface';
import { registerClosedShadowRoot } from './hotkeys';
import { attachInputController, fromDOMPoint } from './input';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import { clearDOMSelection, readDOMSelectionRange } from './selection-writes';
import { createToroidalSlotView } from './toroidal';
import {
  type DecorationDriver,
  type DOMSpec,
  type DOMSyncTrack,
  type MountedEditorHandle,
  type MountEditorOptions,
  SLOT_DIRTY_ALL,
} from './types';

export {
  clearDropIndicators,
  type DOMDragPortApi,
  type DropIndicator,
  getAllMountedViews,
  getLastFocusedViewForEditor,
  getMountedViewsForEditor,
  type MountedViewEntry,
  publishDropIndicator,
  readDropIndicator,
  subscribeDropIndicator,
};

const ceAttr = (ro: boolean) => (ro ? 'false' : 'true');
const hasKeys = (
  v: unknown,
  a: string,
  b: string
): v is Readonly<Record<string, unknown>> =>
  Boolean(v && typeof v === 'object' && a in v && b in v);

type MountScrollRect = {
  bottom: number;
  left: number;
  right: number;
  top: number;
};

type MountScrollMargin =
  | number
  | Readonly<{
      bottom?: number;
      left?: number;
      right?: number;
      top?: number;
    }>;

type MountScrollIntoViewOptions =
  | boolean
  | {
      readonly behavior?: ScrollBehavior;
      readonly block?: ScrollLogicalPosition;
      readonly boundary?: Element | ((parent: Element) => boolean) | null;
      readonly inline?: ScrollLogicalPosition;
      readonly scroll?: boolean;
      readonly scrollMargin?: MountScrollMargin;
      readonly scrollMode?: 'always' | 'if-needed';
      readonly skipOverflowHiddenElements?: boolean;
    };

type ResolvedMountScrollMargin = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

type NormalizedMountScrollOptions = {
  readonly behavior: ScrollBehavior;
  readonly block: ScrollLogicalPosition;
  readonly boundary: Element | ((parent: Element) => boolean) | null;
  readonly defaultReveal: boolean;
  readonly inline: ScrollLogicalPosition;
  readonly scrollMargin: ResolvedMountScrollMargin;
  readonly scrollMode: 'always' | 'if-needed';
  readonly skipOverflowHiddenElements: boolean;
};

const ZERO_SCROLL_MARGIN: ResolvedMountScrollMargin = {
  bottom: 0,
  left: 0,
  right: 0,
  top: 0,
};
const DEFAULT_SCROLL_REVEAL_MARGIN = 4;
const MAX_SCROLL_IFRAME_DEPTH = 16;
const SCROLLABLE_OVERFLOW_RE = /(auto|scroll|overlay)/;
const HIDDEN_OVERFLOW_RE = /\bhidden\b/;

const clampPositivePx = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

const parsePositiveCssPx = (value: string | undefined): number => {
  const n = Number.parseFloat(value ?? '');
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const resolveMountScrollMargin = (
  margin: MountScrollMargin | undefined
): ResolvedMountScrollMargin => {
  if (margin === undefined) return ZERO_SCROLL_MARGIN;
  if (typeof margin === 'number') {
    const px = clampPositivePx(margin);
    return { bottom: px, left: px, right: px, top: px };
  }
  return {
    bottom: clampPositivePx(margin.bottom),
    left: clampPositivePx(margin.left),
    right: clampPositivePx(margin.right),
    top: clampPositivePx(margin.top),
  };
};

const isUsableMountScrollRect = (r: DOMRect | DOMRectReadOnly): boolean =>
  r.width > 0 ||
  r.height > 0 ||
  r.x !== 0 ||
  r.y !== 0 ||
  r.top !== 0 ||
  r.left !== 0 ||
  r.bottom !== 0 ||
  r.right !== 0;

const toMountScrollRect = (r: DOMRect | DOMRectReadOnly): MountScrollRect => ({
  bottom: r.bottom,
  left: r.left,
  right: r.right,
  top: r.top,
});

const hasOnlyDefaultRevealScrollKeys = (
  options: Exclude<MountScrollIntoViewOptions, boolean>
): boolean =>
  (options.scrollMode === undefined || options.scrollMode === 'if-needed') &&
  options.block === undefined &&
  options.inline === undefined &&
  options.behavior === undefined &&
  options.boundary === undefined &&
  options.skipOverflowHiddenElements === undefined;

const normalizeMountScrollOptions = (
  options: MountScrollIntoViewOptions | undefined
): NormalizedMountScrollOptions => {
  if (options === undefined) {
    return {
      behavior: 'auto',
      block: 'nearest',
      boundary: null,
      defaultReveal: true,
      inline: 'nearest',
      scrollMargin: ZERO_SCROLL_MARGIN,
      scrollMode: 'if-needed',
      skipOverflowHiddenElements: true,
    };
  }
  if (typeof options === 'boolean') {
    return {
      behavior: 'auto',
      block: options ? 'start' : 'end',
      boundary: null,
      defaultReveal: false,
      inline: 'nearest',
      scrollMargin: ZERO_SCROLL_MARGIN,
      scrollMode: 'always',
      skipOverflowHiddenElements: true,
    };
  }
  if (hasOnlyDefaultRevealScrollKeys(options)) {
    return {
      behavior: 'auto',
      block: 'nearest',
      boundary: null,
      defaultReveal: options.scrollMargin === undefined,
      inline: 'nearest',
      scrollMargin: resolveMountScrollMargin(options.scrollMargin),
      scrollMode: 'if-needed',
      skipOverflowHiddenElements: true,
    };
  }
  const scrollMode = options.scrollMode ?? 'always';
  return {
    behavior: options.behavior ?? 'auto',
    block: options.block ?? (scrollMode === 'always' ? 'center' : 'nearest'),
    boundary: options.boundary ?? null,
    defaultReveal: false,
    inline: options.inline ?? 'nearest',
    scrollMargin: resolveMountScrollMargin(options.scrollMargin),
    scrollMode,
    skipOverflowHiddenElements: options.skipOverflowHiddenElements ?? true,
  };
};

const getFlatParentElement = (node: Element): Element | null => {
  const slot = (node as { readonly assignedSlot?: HTMLSlotElement | null })
    .assignedSlot;
  if (slot) return slot;
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode?.();
  if (root && root.nodeType === 11) {
    return (root as ShadowRoot).host ?? null;
  }
  return null;
};

const getComputedOrInlineStyle = (
  element: Element
): CSSStyleDeclaration | undefined =>
  element.ownerDocument?.defaultView?.getComputedStyle?.(element) ??
  (element instanceof HTMLElement ? element.style : undefined);

const readElementScrollMargins = (element: Element) => {
  const style = getComputedOrInlineStyle(element);
  const inlineStyle =
    element instanceof HTMLElement ? element.style : undefined;
  return {
    bottom: parsePositiveCssPx(
      style?.scrollMarginBottom || inlineStyle?.scrollMarginBottom
    ),
    left: parsePositiveCssPx(
      style?.scrollMarginLeft || inlineStyle?.scrollMarginLeft
    ),
    right: parsePositiveCssPx(
      style?.scrollMarginRight || inlineStyle?.scrollMarginRight
    ),
    top: parsePositiveCssPx(
      style?.scrollMarginTop || inlineStyle?.scrollMarginTop
    ),
  };
};

const canScrollElementAxis = (
  el: Element,
  style: CSSStyleDeclaration | undefined,
  axis: 'x' | 'y',
  skipOverflowHiddenElements: boolean
): boolean => {
  const overflow =
    axis === 'y'
      ? `${style?.overflowY ?? ''} ${style?.overflow ?? ''}`
      : `${style?.overflowX ?? ''} ${style?.overflow ?? ''}`;
  const overflowAllows =
    SCROLLABLE_OVERFLOW_RE.test(overflow) ||
    (!skipOverflowHiddenElements && HIDDEN_OVERFLOW_RE.test(overflow));
  return (
    overflowAllows &&
    (axis === 'y'
      ? el.scrollHeight > el.clientHeight
      : el.scrollWidth > el.clientWidth)
  );
};

const resolveScrollPadPx = (
  value: string | undefined,
  size: number
): number => {
  const n = Number.parseFloat(value ?? '');
  if (!Number.isFinite(n) || n <= 0) return 0;
  return value?.trim().endsWith('%') ? (n / 100) * size : n;
};

const paddedScrollBox = (
  rect: {
    bottom: number;
    height: number;
    left: number;
    right: number;
    top: number;
    width: number;
  },
  style: CSSStyleDeclaration | undefined,
  margin: number,
  scaleX = 1,
  scaleY = 1
): MountScrollRect => ({
  bottom:
    rect.bottom -
    resolveScrollPadPx(style?.scrollPaddingBottom, rect.height / scaleY) *
      scaleY -
    margin,
  left:
    rect.left +
    resolveScrollPadPx(style?.scrollPaddingLeft, rect.width / scaleX) * scaleX +
    margin,
  right:
    rect.right -
    resolveScrollPadPx(style?.scrollPaddingRight, rect.width / scaleX) *
      scaleX -
    margin,
  top:
    rect.top +
    resolveScrollPadPx(style?.scrollPaddingTop, rect.height / scaleY) * scaleY +
    margin,
});

const getElementTransformScale = (el: Element, rect: DOMRectReadOnly) => {
  if (!(el instanceof HTMLElement)) return { x: 1, y: 1 };
  return {
    x: el.offsetWidth > 0 && rect.width > 0 ? rect.width / el.offsetWidth : 1,
    y:
      el.offsetHeight > 0 && rect.height > 0
        ? rect.height / el.offsetHeight
        : 1,
  };
};

const getScrollContainerRectBox = (
  el: Element,
  style: CSSStyleDeclaration | undefined,
  scale: { x: number; y: number },
  margin: number
): MountScrollRect => {
  const rect = el.getBoundingClientRect();
  const borderTop = parsePositiveCssPx(style?.borderTopWidth) * scale.y;
  const borderBottom = parsePositiveCssPx(style?.borderBottomWidth) * scale.y;
  const borderLeft = parsePositiveCssPx(style?.borderLeftWidth) * scale.x;
  const borderRight = parsePositiveCssPx(style?.borderRightWidth) * scale.x;
  const top = rect.top + borderTop;
  const bottom =
    el.clientHeight > 0
      ? Math.min(rect.bottom - borderBottom, top + el.clientHeight * scale.y)
      : rect.bottom - borderBottom;
  const isRtl = style?.direction === 'rtl';
  const left =
    isRtl && el.clientWidth > 0
      ? Math.max(
          rect.left + borderLeft,
          rect.right - borderRight - el.clientWidth * scale.x
        )
      : rect.left + borderLeft;
  const right =
    !isRtl && el.clientWidth > 0
      ? Math.min(rect.right - borderRight, left + el.clientWidth * scale.x)
      : rect.right - borderRight;
  return paddedScrollBox(
    {
      bottom,
      height: Math.max(0, bottom - top),
      left,
      right,
      top,
      width: Math.max(0, right - left),
    },
    style,
    margin,
    scale.x,
    scale.y
  );
};

const getMountVisibleViewportBox = (
  win: Window,
  scrollingElement: Element,
  margin: number
): MountScrollRect => {
  const vv = win.visualViewport;
  const height = vv?.height ?? win.innerHeight;
  const width = vv?.width ?? win.innerWidth;
  const top = vv
    ? Math.min(Math.max(0, vv.pageTop - win.scrollY), Math.max(0, vv.offsetTop))
    : 0;
  const left = vv
    ? Math.min(
        Math.max(0, vv.pageLeft - win.scrollX),
        Math.max(0, vv.offsetLeft)
      )
    : 0;
  return paddedScrollBox(
    { bottom: top + height, height, left, right: left + width, top, width },
    win.getComputedStyle?.(scrollingElement),
    margin
  );
};

const shiftScrollRect = (
  r: MountScrollRect,
  dx: number,
  dy: number
): MountScrollRect => ({
  bottom: r.bottom - dy,
  left: r.left - dx,
  right: r.right - dx,
  top: r.top - dy,
});

const computeAxisScrollDelta = ({
  align,
  end,
  high,
  low,
  ownHigh,
  ownLow,
  rtl = false,
  scrollMode,
  start,
}: {
  align: ScrollLogicalPosition;
  end: number;
  high: number;
  low: number;
  ownHigh?: number;
  ownLow?: number;
  rtl?: boolean;
  scrollMode: 'always' | 'if-needed';
  start: number;
}): number => {
  if (low >= high) return 0;
  if (scrollMode === 'if-needed' && start >= low && end <= high) return 0;
  if (align === 'start') return rtl ? end - high : start - low;
  if (align === 'end') return rtl ? start - low : end - high;
  if (align === 'center') return (start + end) / 2 - (low + high) / 2;
  if (start < low && end > high) return 0;
  if (start < low) {
    const d = low - start;
    return ownHigh === undefined
      ? -d
      : -Math.min(d, Math.max(0, ownHigh - end));
  }
  if (end > high) {
    const d = end - high;
    return ownLow === undefined ? d : Math.min(d, Math.max(0, start - ownLow));
  }
  return 0;
};

const clampAxisDelta = (
  current: number,
  delta: number,
  maxOffset: number,
  rtl = false
): number => {
  if (delta === 0) return 0;
  const min = rtl ? -maxOffset : 0;
  const max = rtl ? 0 : maxOffset;
  return Math.min(max, Math.max(min, current + delta)) - current;
};

const resolveReducedMotionBehavior = (
  win: Window | null | undefined,
  behavior: ScrollBehavior
): ScrollBehavior =>
  behavior === 'smooth' &&
  win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    ? 'instant'
    : behavior;

const applyMountElementScroll = (
  el: Element,
  dx: number,
  dy: number,
  behavior: ScrollBehavior,
  isRtl = false
) => {
  const effectiveBehavior = resolveReducedMotionBehavior(
    el.ownerDocument?.defaultView,
    behavior
  );
  const prevLeft = el.scrollLeft;
  const prevTop = el.scrollTop;
  const nextLeft = prevLeft + dx;
  const nextTop = prevTop + dy;
  if (effectiveBehavior === 'smooth' && typeof el.scroll === 'function') {
    const appliedDx = clampAxisDelta(
      prevLeft,
      dx,
      Math.max(0, el.scrollWidth - el.clientWidth),
      isRtl
    );
    const appliedDy = clampAxisDelta(
      prevTop,
      dy,
      Math.max(0, el.scrollHeight - el.clientHeight)
    );
    if (appliedDx !== 0 || appliedDy !== 0) {
      el.scroll({ behavior: effectiveBehavior, left: nextLeft, top: nextTop });
    }
    return { dx: appliedDx, dy: appliedDy };
  }
  if (typeof el.scroll === 'function') {
    el.scroll({ behavior: effectiveBehavior, left: nextLeft, top: nextTop });
  }
  if (el.scrollTop === prevTop && dy !== 0) {
    el.scrollTop = nextTop;
  }
  if (el.scrollLeft === prevLeft && dx !== 0) {
    el.scrollLeft = nextLeft;
  }
  return { dx: el.scrollLeft - prevLeft, dy: el.scrollTop - prevTop };
};

const isRectOutsideBox = (
  rect: MountScrollRect,
  box: MountScrollRect,
  tolerance = 0
): boolean =>
  rect.top < box.top - tolerance ||
  rect.bottom > box.bottom + tolerance ||
  rect.left < box.left - tolerance ||
  rect.right > box.right + tolerance;

const scrollMountAncestors = (
  startElement: Element,
  scrollingElement: Element,
  rect: MountScrollRect,
  visibleBox: MountScrollRect | null,
  options: NormalizedMountScrollOptions,
  primaryScrollElement?: Element | null,
  initialAligned?: Readonly<{ x: boolean; y: boolean }>
) => {
  let cur = rect;
  let alignedPrimaryX = initialAligned?.x ?? false;
  let alignedPrimaryY = initialAligned?.y ?? false;
  const margin = options.defaultReveal ? DEFAULT_SCROLL_REVEAL_MARGIN : 0;
  const startStyle = getComputedOrInlineStyle(startElement);
  if (startStyle?.position === 'fixed' || options.boundary === startElement) {
    return { alignedPrimaryX, alignedPrimaryY, cur, stopped: true };
  }
  for (
    let el = getFlatParentElement(startElement);
    el;
    el = getFlatParentElement(el)
  ) {
    if (typeof options.boundary === 'function' && !options.boundary(el)) {
      return { alignedPrimaryX, alignedPrimaryY, cur, stopped: true };
    }
    if (el === scrollingElement) {
      return {
        alignedPrimaryX,
        alignedPrimaryY,
        cur,
        stopped: options.boundary === el,
      };
    }
    const style = getComputedOrInlineStyle(el);
    const scrollY = canScrollElementAxis(
      el,
      style,
      'y',
      options.skipOverflowHiddenElements
    );
    const scrollX = canScrollElementAxis(
      el,
      style,
      'x',
      options.skipOverflowHiddenElements
    );
    if (scrollY || scrollX) {
      const scale = getElementTransformScale(el, el.getBoundingClientRect());
      const own = getScrollContainerRectBox(el, style, scale, margin);
      const isRtl = style?.direction === 'rtl';
      const dy = scrollY
        ? visibleBox
          ? computeAxisScrollDelta({
              align: 'nearest',
              end: cur.bottom,
              high: Math.min(own.bottom, visibleBox.bottom),
              low: Math.max(own.top, visibleBox.top),
              ownHigh: own.bottom,
              ownLow: own.top,
              scrollMode: 'if-needed',
              start: cur.top,
            })
          : computeAxisScrollDelta({
              align: alignedPrimaryY ? 'nearest' : options.block,
              end: cur.bottom,
              high: own.bottom,
              low: own.top,
              scrollMode: alignedPrimaryY ? 'if-needed' : options.scrollMode,
              start: cur.top,
            })
        : 0;
      const dx = scrollX
        ? visibleBox
          ? computeAxisScrollDelta({
              align: 'nearest',
              end: cur.right,
              high: Math.min(own.right, visibleBox.right),
              low: Math.max(own.left, visibleBox.left),
              ownHigh: own.right,
              ownLow: own.left,
              rtl: isRtl,
              scrollMode: 'if-needed',
              start: cur.left,
            })
          : computeAxisScrollDelta({
              align: alignedPrimaryX ? 'nearest' : options.inline,
              end: cur.right,
              high: own.right,
              low: own.left,
              rtl: isRtl,
              scrollMode: alignedPrimaryX ? 'if-needed' : options.scrollMode,
              start: cur.left,
            })
        : 0;
      if (dy !== 0 || dx !== 0) {
        const applied = applyMountElementScroll(
          el,
          dx / scale.x,
          dy / scale.y,
          options.behavior,
          isRtl
        );
        cur = shiftScrollRect(cur, applied.dx * scale.x, applied.dy * scale.y);
      }
      if (
        scrollY &&
        (el === primaryScrollElement ||
          (!visibleBox && !alignedPrimaryY && options.block !== 'nearest'))
      ) {
        alignedPrimaryY = true;
      }
      if (el === primaryScrollElement && scrollX) {
        alignedPrimaryX = true;
      }
    }
    if (style?.position === 'fixed' || options.boundary === el) {
      return { alignedPrimaryX, alignedPrimaryY, cur, stopped: true };
    }
  }
  return { alignedPrimaryX, alignedPrimaryY, cur, stopped: false };
};

const scrollMountRectIntoView = ({
  options,
  primaryScrollElement,
  rect,
  startElement,
}: {
  options?: MountScrollIntoViewOptions;
  primaryScrollElement?: Element | null;
  rect: MountScrollRect;
  startElement: Element;
}): void => {
  const normalized = normalizeMountScrollOptions(options);
  const margin = normalized.defaultReveal ? DEFAULT_SCROLL_REVEAL_MARGIN : 0;
  const cssMargins = readElementScrollMargins(startElement);
  const margins = {
    bottom: Math.max(cssMargins.bottom, normalized.scrollMargin.bottom),
    left: Math.max(cssMargins.left, normalized.scrollMargin.left),
    right: Math.max(cssMargins.right, normalized.scrollMargin.right),
    top: Math.max(cssMargins.top, normalized.scrollMargin.top),
  };
  let cur: MountScrollRect = {
    bottom: rect.bottom + margins.bottom,
    left: rect.left - margins.left,
    right: rect.right + margins.right,
    top: rect.top - margins.top,
  };
  let currentStart: Element = startElement;
  let alignedPrimaryX = false;
  let alignedPrimaryY = false;

  for (let depth = 0; depth < MAX_SCROLL_IFRAME_DEPTH; depth += 1) {
    const doc = currentStart.ownerDocument;
    const scrollingElement = doc?.scrollingElement ?? doc?.documentElement;
    if (!scrollingElement) return;
    const {
      alignedPrimaryX: nextAlignedX,
      alignedPrimaryY: nextAlignedY,
      cur: afterAncestors,
      stopped,
    } = scrollMountAncestors(
      currentStart,
      scrollingElement,
      cur,
      null,
      normalized,
      depth === 0 ? primaryScrollElement : null,
      { x: alignedPrimaryX, y: alignedPrimaryY }
    );
    alignedPrimaryX = nextAlignedX;
    alignedPrimaryY = nextAlignedY;
    cur = afterAncestors;
    if (stopped) return;

    const win = doc.defaultView;
    if (!win) return;
    const rootStyle = win.getComputedStyle?.(scrollingElement);
    const isRtl = rootStyle?.direction === 'rtl';
    let visible = getMountVisibleViewportBox(win, scrollingElement, margin);
    const boundedPrimaryX =
      depth === 0 &&
      alignedPrimaryX &&
      Boolean(
        primaryScrollElement &&
        primaryScrollElement !== scrollingElement &&
        primaryScrollElement !== doc.body &&
        primaryScrollElement !== doc.documentElement &&
        primaryScrollElement.scrollWidth > primaryScrollElement.clientWidth &&
        primaryScrollElement.contains(currentStart)
      );
    const dy =
      scrollingElement.scrollHeight > scrollingElement.clientHeight
        ? computeAxisScrollDelta({
            align: alignedPrimaryY ? 'nearest' : normalized.block,
            end: cur.bottom,
            high: visible.bottom,
            low: visible.top,
            scrollMode: alignedPrimaryY ? 'if-needed' : normalized.scrollMode,
            start: cur.top,
          })
        : 0;
    const dx =
      !boundedPrimaryX &&
      scrollingElement.scrollWidth > scrollingElement.clientWidth
        ? computeAxisScrollDelta({
            align: alignedPrimaryX ? 'nearest' : normalized.inline,
            end: cur.right,
            high: visible.right,
            low: visible.left,
            rtl: isRtl,
            scrollMode: alignedPrimaryX ? 'if-needed' : normalized.scrollMode,
            start: cur.left,
          })
        : 0;
    const windowBehavior = resolveReducedMotionBehavior(
      win,
      normalized.behavior
    );
    if (dy !== 0 || dx !== 0) {
      if (windowBehavior === 'smooth') {
        const appliedDx = clampAxisDelta(
          win.scrollX,
          dx,
          Math.max(
            0,
            scrollingElement.scrollWidth - scrollingElement.clientWidth
          ),
          isRtl
        );
        const appliedDy = clampAxisDelta(
          win.scrollY,
          dy,
          Math.max(
            0,
            scrollingElement.scrollHeight - scrollingElement.clientHeight
          )
        );
        if (appliedDx !== 0 || appliedDy !== 0) {
          win.scrollBy({ behavior: 'smooth', left: dx, top: dy });
          cur = shiftScrollRect(cur, appliedDx, appliedDy);
        }
      } else {
        const prevY = win.scrollY;
        const prevX = win.scrollX;
        if (windowBehavior === 'instant') {
          try {
            win.scrollBy({ behavior: 'instant', left: dx, top: dy });
          } catch {
            win.scrollBy(dx, dy);
          }
        } else {
          win.scrollBy(dx, dy);
        }
        cur = shiftScrollRect(cur, win.scrollX - prevX, win.scrollY - prevY);
      }
      visible = getMountVisibleViewportBox(win, scrollingElement, margin);
    }

    if (windowBehavior !== 'smooth') {
      const canDocScrollY =
        scrollingElement.scrollHeight > scrollingElement.clientHeight;
      if (!canDocScrollY && isRectOutsideBox(cur, visible)) {
        ({ cur } = scrollMountAncestors(
          currentStart,
          scrollingElement,
          cur,
          visible,
          normalized
        ));
      }
    }

    let frame: Element | null = null;
    try {
      frame = win.frameElement;
    } catch {
      frame = null;
    }
    if (!frame || frame.ownerDocument === doc) return;
    if (
      normalized.boundary === frame ||
      (typeof normalized.boundary === 'function' && !normalized.boundary(frame))
    ) {
      return;
    }
    const frameRect = frame.getBoundingClientRect();
    const frameStyle = getComputedOrInlineStyle(frame);
    const frameScale = getElementTransformScale(frame, frameRect);
    const offsetX =
      frameRect.left +
      (parsePositiveCssPx(frameStyle?.borderLeftWidth) +
        parsePositiveCssPx(frameStyle?.paddingLeft)) *
        frameScale.x;
    const offsetY =
      frameRect.top +
      (parsePositiveCssPx(frameStyle?.borderTopWidth) +
        parsePositiveCssPx(frameStyle?.paddingTop)) *
        frameScale.y;
    cur = {
      bottom: offsetY + cur.bottom * frameScale.y,
      left: offsetX + cur.left * frameScale.x,
      right: offsetX + cur.right * frameScale.x,
      top: offsetY + cur.top * frameScale.y,
    };
    currentStart = frame;
  }
};

const PROTECTED_NODE_DECO_ATTRS = new Set([
  'contenteditable',
  'data-editor',
  'data-editor-inline',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-root',
  'data-editor-virtualized',
  'data-editor-void',
  'data-foreign-surface',
  'data-node-key',
  'data-node-type',
  'data-widget-content',
  'data-widget-key',
  'data-widget-portal',
  'role',
]);

function serializeStyleAttr(styleObj: Record<string, unknown>): string {
  return Object.entries(styleObj)
    .filter(([, sv]) => sv !== undefined && sv !== null && sv !== '')
    .map(([sk, sv]) => {
      const prop = sk.startsWith('--')
        ? sk
        : sk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      return `${prop}:${String(sv)}`;
    })
    .join(';');
}

/** Builds a `decorateTextLeaf` callback from an editor's installed runtime decorators. */
export function createRuntimeDecorateTextLeaf(
  editor: Editor
): NonNullable<DOMSpec['decorateTextLeaf']> | undefined {
  const runtimeDecorators = editor._runtimeDecorators ?? [];
  if (runtimeDecorators.length === 0) return undefined;
  return (
    leaf: import('../core').TextNode,
    path: Path
  ): ReadonlyArray<{
    readonly anchorOffset: number;
    readonly attrs?: Readonly<Record<string, string | undefined>>;
    readonly className?: string;
    readonly focusOffset: number;
  }> => {
    const spans: Array<{
      readonly anchorOffset: number;
      readonly attrs?: Readonly<Record<string, string | undefined>>;
      readonly className?: string;
      readonly focusOffset: number;
    }> = [];
    for (const entry of runtimeDecorators) {
      const dec = entry.decorate as
        | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
        | {
            readonly attributes?: Readonly<Record<string, unknown>>;
            readonly read?: (ctx: {
              readonly editor: Editor;
              readonly entry: readonly [Descendant, Path];
            }) => readonly unknown[];
          };
      const specAttrs =
        dec &&
        typeof dec === 'object' &&
        dec.attributes &&
        typeof dec.attributes === 'object'
          ? (dec.attributes as Record<string, unknown>)
          : undefined;
      let rawRanges: readonly unknown[] | undefined;
      try {
        if (typeof dec === 'function') {
          rawRanges = dec(leaf, path, { editor });
        } else if (dec && typeof dec.read === 'function') {
          rawRanges = dec.read({ editor, entry: [leaf, path] });
        }
      } catch {
        continue;
      }
      if (!Array.isArray(rawRanges)) continue;
      for (const item of rawRanges) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const range = (rec.range ?? rec) as {
          readonly anchor?: { readonly offset?: number; readonly path?: Path };
          readonly focus?: { readonly offset?: number; readonly path?: Path };
        };
        if (
          !range.anchor ||
          !range.focus ||
          typeof range.anchor.offset !== 'number' ||
          typeof range.focus.offset !== 'number'
        ) {
          continue;
        }
        const aPath = range.anchor.path;
        const fPath = range.focus.path;
        if (
          Array.isArray(aPath) &&
          Array.isArray(fPath) &&
          (aPath.length !== path.length ||
            fPath.length !== path.length ||
            !aPath.every((v, idx) => v === path[idx]) ||
            !fPath.every((v, idx) => v === path[idx]))
        ) {
          continue;
        }
        const itemAttrs =
          (rec.attributes as Record<string, unknown> | undefined) ??
          (rec.attrs as Record<string, unknown> | undefined);
        const specClassName =
          typeof specAttrs?.className === 'string' &&
          specAttrs.className.length > 0
            ? specAttrs.className
            : undefined;
        const itemClassName =
          typeof rec.className === 'string' && rec.className.length > 0
            ? rec.className
            : typeof itemAttrs?.className === 'string' &&
                itemAttrs.className.length > 0
              ? itemAttrs.className
              : undefined;
        const className =
          specClassName && itemClassName
            ? `${specClassName} ${itemClassName}`
            : (itemClassName ?? specClassName);
        let mergedAttrs: Record<string, unknown> | undefined;
        if (specAttrs && itemAttrs) {
          mergedAttrs = { ...specAttrs, ...itemAttrs };
          if (
            specAttrs.style &&
            itemAttrs.style &&
            typeof specAttrs.style === 'object' &&
            typeof itemAttrs.style === 'object'
          ) {
            mergedAttrs.style = {
              ...(specAttrs.style as Record<string, unknown>),
              ...(itemAttrs.style as Record<string, unknown>),
            };
          }
        } else {
          mergedAttrs = itemAttrs ?? specAttrs;
        }
        let cleanAttrs: Record<string, string | undefined> | undefined;
        if (mergedAttrs) {
          for (const [k, v] of Object.entries(mergedAttrs)) {
            if (k === 'className' || v === undefined) continue;
            if (k === 'style' && v !== null && typeof v === 'object') {
              const css = serializeStyleAttr(v as Record<string, unknown>);
              if (css) {
                cleanAttrs ??= {};
                cleanAttrs[k] = css;
              }
            } else {
              cleanAttrs ??= {};
              cleanAttrs[k] =
                typeof v === 'string' ||
                typeof v === 'number' ||
                typeof v === 'boolean' ||
                typeof v === 'bigint' ||
                v === null
                  ? String(v)
                  : typeof v === 'symbol'
                    ? v.toString()
                    : JSON.stringify(v);
            }
          }
        }
        spans.push({
          anchorOffset: range.anchor.offset,
          ...(cleanAttrs ? { attrs: cleanAttrs } : {}),
          ...(className ? { className } : {}),
          focusOffset: range.focus.offset,
        });
      }
    }
    return spans;
  };
}

/**
 * Zero-React DOM mount entrypoint for `platejs/dom`.
 * Supports direct SSR adoption (`adopt: true`), single O(changed-path) NodeKey tree-diff
 * reconciliation, 4-lane DOM-first rendering, and opt-in toroidal virtualization.
 */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountEditorOptions = {}
): MountedEditorHandle {
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = adopt ? host : doc.createElement('div');
  const { domSpec: baseDomSpec } = options;
  const rawRoot = options.root ?? editor.read.view?.root?.();
  const root = rawRoot === 'main' ? undefined : rawRoot;
  let activeDecorations = options.decorations;
  const appliedAttrKeys = new Set<string>();

  const setOrRemoveAttr = (name: string, val: string | undefined) => {
    if (val) editable.setAttribute(name, val);
    else editable.removeAttribute(name);
  };

  const applyEditableAttrs = (
    attrs: Readonly<Record<string, string | undefined>> | undefined
  ) => {
    for (const prevKey of appliedAttrKeys) {
      if (attrs?.[prevKey] === undefined) {
        if (prevKey === 'role') {
          editable.setAttribute('role', 'textbox');
        } else if (prevKey === 'aria-multiline') {
          if (!attrs || !('aria-multiline' in attrs)) {
            editable.setAttribute('aria-multiline', 'true');
          } else {
            editable.removeAttribute('aria-multiline');
          }
        } else {
          editable.removeAttribute(prevKey);
        }
        appliedAttrKeys.delete(prevKey);
      }
    }
    if (!attrs) return;
    for (const [k, v] of Object.entries(attrs)) {
      if (k.toLowerCase().startsWith('on')) continue;
      if (v === undefined) {
        editable.removeAttribute(k);
        appliedAttrKeys.delete(k);
      } else {
        editable.setAttribute(k, v);
        appliedAttrKeys.add(k);
      }
    }
  };

  const withEditorClass = (className: string | undefined): string =>
    className
      ? className.split(/\s+/).includes('editor-editor')
        ? className
        : `editor-editor ${className}`
      : 'editor-editor';

  const applyVisualPatch = (
    patch: Pick<
      MountEditorOptions,
      'attributes' | 'className' | 'placeholder' | 'spellCheck'
    >,
    isInit: boolean
  ) => {
    if (!adopt && (isInit || 'className' in patch)) {
      editable.className = withEditorClass(patch.className);
    } else if (
      adopt &&
      isInit &&
      !editable.classList.contains('editor-editor')
    ) {
      editable.classList.add('editor-editor');
    }
    if ('placeholder' in patch && (!isInit || patch.placeholder)) {
      setOrRemoveAttr('data-placeholder', patch.placeholder);
    }
    if ('spellCheck' in patch && (!isInit || patch.spellCheck !== undefined)) {
      if (patch.spellCheck !== undefined) {
        editable.spellcheck = patch.spellCheck;
      }
      setOrRemoveAttr(
        'spellcheck',
        patch.spellCheck !== undefined ? String(patch.spellCheck) : undefined
      );
    }
    if (isInit || 'attributes' in patch) applyEditableAttrs(patch.attributes);
  };

  let mountReadOnly: boolean | undefined =
    options.readOnly !== undefined ? Boolean(options.readOnly) : undefined;
  let domHostPort: DOMHostPortApi | undefined;
  const computeReadOnly = (): boolean => {
    if (mountReadOnly === true) return true;
    const controls = EDITOR_INTERNALS.get(editor);
    return controls?.isReadOnly
      ? controls.isReadOnly(domHostPort)
      : Boolean(editor.read.readOnly());
  };
  let isReadOnlyState = computeReadOnly();

  const initAttrs = options.attributes;
  for (const [k, v] of [
    ['contenteditable', ceAttr(isReadOnlyState)],
    ['role', initAttrs?.role ?? 'textbox'],
    ['data-editor', 'true'],
    ['data-editor-root', root ?? 'main'],
  ] as const) {
    editable.setAttribute(k, v);
  }
  if (!initAttrs || !('aria-multiline' in initAttrs)) {
    editable.setAttribute('aria-multiline', 'true');
  } else if (initAttrs['aria-multiline'] === undefined) {
    editable.removeAttribute('aria-multiline');
  } else {
    editable.setAttribute('aria-multiline', initAttrs['aria-multiline']);
  }
  applyVisualPatch(options, true);

  const isOwnedWidgetContent = (el: Element): boolean => {
    let cur = el.parentElement;
    while (cur && cur !== editable) {
      if (
        cur.hasAttribute('data-foreign-surface') ||
        cur.hasAttribute('data-editor-root')
      ) {
        return false;
      }
      cur = cur.parentElement;
    }
    return cur === editable;
  };
  const hasNonEditableAncestor = (el: Element): boolean => {
    let cur = el.parentElement;
    while (cur && cur !== editable) {
      const ce = cur.getAttribute('contenteditable');
      if (ce === 'false') return true;
      if (ce === 'true' || ce === '') return false;
      cur = cur.parentElement;
    }
    return false;
  };
  const syncWidgetContentReadOnly = (ro: boolean) => {
    for (const el of editable.querySelectorAll(
      '[data-widget-content="true"]'
    )) {
      if (!isOwnedWidgetContent(el)) continue;
      const parentVoidHost = el.parentElement;
      if (
        parentVoidHost &&
        parentVoidHost.getAttribute('data-editor-void') === 'true' &&
        (parentVoidHost.hasAttribute('data-editor-inline') ||
          el.tagName === 'SPAN')
      ) {
        if (el.getAttribute('contenteditable') !== 'false') {
          el.setAttribute('contenteditable', 'false');
        }
        continue;
      }
      if (ro) {
        if (el.getAttribute('contenteditable') !== 'false') {
          el.setAttribute('contenteditable', 'false');
        }
      } else if (el.getAttribute('data-editor-spacer') === 'true') {
        if (el.hasAttribute('contenteditable')) {
          el.removeAttribute('contenteditable');
        }
      } else if (hasNonEditableAncestor(el)) {
        if (el.getAttribute('contenteditable') !== 'true') {
          el.setAttribute('contenteditable', 'true');
        }
      } else if (el.hasAttribute('contenteditable')) {
        el.removeAttribute('contenteditable');
      }
    }
  };

  const runtimeDecorators = editor._runtimeDecorators ?? [];
  const hasRuntimeDecorators = runtimeDecorators.length > 0;
  const decorateTextLeaf = createRuntimeDecorateTextLeaf(editor);
  const domSpec =
    baseDomSpec?.decorateTextLeaf || !decorateTextLeaf
      ? baseDomSpec
      : { ...baseDomSpec, decorateTextLeaf };
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();
  let decorationDriver: DecorationDriver | null = null;
  let decorationDriverLoading = false;
  let destroyed = false;

  const resolveKey = (node: Descendant): NodeKey =>
    editor.read.key(node, root) ?? (0 as unknown as NodeKey);
  const blockAt = (idx: number) => editor.read.blockAt(idx, root);
  const resolveDomPoint = (pt: Point, preferAfterBoundary = false) =>
    toDOMPoint(slotView, pt, null, blockAt, preferAfterBoundary);
  let liveViewport = options.viewport;
  const isSubView = Boolean(EDITOR_INTERNALS.get(editor)?.parentEditor);

  const slotView = options.virtualize
    ? createToroidalSlotView(editable, domSpec, options.widgetHooks, {
        editor,
        estimatedBlockSize: options.estimatedBlockSize,
        isReadOnly: () => isReadOnlyState,
        kit: () => editor.kit,
        overscan: options.overscan,
        schema: editor.kit.schema,
        viewportHeightPx: options.viewportHeightPx,
      })
    : createLinearSlotView(
        editable,
        domSpec,
        options.widgetHooks,
        () => editor.kit.schema,
        () => editor.kit,
        () => isReadOnlyState,
        editor
      );

  if (slotView.isVirtualized) {
    editable.setAttribute('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(blockAt, () => editor.read.blockCount(root));
  }
  slotView.setChildrenProvider?.(() => editor.read.children(root));

  const syncWidgets = () => {
    const onSync = options.widgetHooks?.onSyncHoles;
    const holes = onSync ? slotView.getActiveHoles?.() : undefined;
    if (holes && onSync) onSync(holes);
  };

  const syncDecorations = () => {
    if (!activeDecorations) {
      decorationDriver?.sync(editable, [], () => null);
      return;
    }
    if (!decorationDriver) {
      if (!decorationDriverLoading) {
        decorationDriverLoading = true;
        void import('./highlights').then((mod) => {
          decorationDriverLoading = false;
          if (destroyed) return;
          decorationDriver = mod.createHighlightDecorationDriver();
          syncDecorations();
        });
      }
      return;
    }
    decorationDriver.sync(editable, activeDecorations(editor), resolveDomPoint);
  };

  const autoForeignDisposers = new Map<HTMLElement, () => void>();
  const syncForeignSurfaces = () => {
    const hasCustom = Boolean(
      domSpec?.element || editor.kit.domElementSpecs.size > 0
    );
    if (
      !hasCustom &&
      autoForeignDisposers.size === 0 &&
      foreignSurfaces.entries().length === 0
    ) {
      return;
    }
    for (const [el, dispose] of autoForeignDisposers) {
      if (!el.isConnected || !editable.contains(el)) {
        dispose();
        autoForeignDisposers.delete(el);
      }
    }
    if (!hasCustom) return;
    const existing = new Set(foreignSurfaces.entries().map((e) => e.element));
    for (const el of editable.querySelectorAll<HTMLElement>(
      '[data-foreign-surface]'
    )) {
      if (existing.has(el)) continue;
      const k = el.getAttribute('data-foreign-surface');
      autoForeignDisposers.set(
        el,
        foreignSurfaces.register({
          element: el,
          kind:
            k === 'external-text' || k === 'nested-editor'
              ? k
              : 'foreign-widget',
        })
      );
    }
  };

  const appliedNodeDecoAttrs = new Map<HTMLElement, Set<string>>();
  const syncRuntimeNodeDecorations = () => {
    if (!hasRuntimeDecorators && appliedNodeDecoAttrs.size === 0) return;
    const desiredByEl = new Map<HTMLElement, Map<string, string>>();
    if (hasRuntimeDecorators) {
      const children = editor.read.children(root);
      const indices: Iterable<number> =
        slotView.isVirtualized && slotView.getMountedBlockIndices
          ? slotView.getMountedBlockIndices()
          : Array.from({ length: children.length }, (_, idx) => idx);
      for (const i of indices) {
        const block = children[i];
        if (!block) continue;
        const blockPath: Path = [i];
        for (const entry of runtimeDecorators) {
          const dec = entry.decorate as
            | ((node: Descendant, p: Path, ctx: unknown) => readonly unknown[])
            | {
                readonly read?: (ctx: {
                  readonly editor: Editor;
                  readonly entry: readonly [Descendant, Path];
                }) => readonly unknown[];
              };
          let rawItems: readonly unknown[] | undefined;
          try {
            if (typeof dec === 'function') {
              rawItems = dec(block, blockPath, { editor });
            } else if (dec && typeof dec.read === 'function') {
              rawItems = dec.read({ editor, entry: [block, blockPath] });
            }
          } catch {
            continue;
          }
          if (!Array.isArray(rawItems) || rawItems.length === 0) continue;
          for (const item of rawItems) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            if (rec.kind !== 'node') continue;
            const rawAttrs = rec.attributes;
            if (!rawAttrs || typeof rawAttrs !== 'object') continue;
            let targetIdx = i;
            if (rec.at !== undefined) {
              if (
                !Array.isArray(rec.at) ||
                rec.at.length !== 1 ||
                typeof rec.at[0] !== 'number'
              ) {
                continue;
              }
              targetIdx = rec.at[0];
            }
            const targetEl = slotView.getBlockElement(targetIdx);
            if (!targetEl) continue;
            let desired = desiredByEl.get(targetEl);
            for (const [k, v] of Object.entries(
              rawAttrs as Record<string, unknown>
            )) {
              const lower = k.toLowerCase();
              if (
                k === 'className' ||
                lower.startsWith('on') ||
                PROTECTED_NODE_DECO_ATTRS.has(lower) ||
                v === undefined ||
                v === null ||
                v === false
              ) {
                continue;
              }
              let attrVal: string;
              if (k === 'style' && typeof v === 'object') {
                attrVal = serializeStyleAttr(v as Record<string, unknown>);
                if (!attrVal) continue;
              } else {
                attrVal =
                  v === true
                    ? ''
                    : typeof v === 'string' ||
                        typeof v === 'number' ||
                        typeof v === 'bigint'
                      ? String(v)
                      : typeof v === 'symbol'
                        ? v.toString()
                        : JSON.stringify(v);
              }
              if (!desired) {
                desired = new Map<string, string>();
                desiredByEl.set(targetEl, desired);
              }
              desired.set(k, attrVal);
            }
          }
        }
      }
    }
    for (const [el, prevAttrs] of appliedNodeDecoAttrs) {
      const desired = desiredByEl.get(el);
      if (!desired) {
        for (const k of prevAttrs) {
          el.removeAttribute(k);
        }
        appliedNodeDecoAttrs.delete(el);
        continue;
      }
      for (const k of prevAttrs) {
        if (!desired.has(k)) {
          el.removeAttribute(k);
        }
      }
    }
    for (const [el, desired] of desiredByEl) {
      for (const [k, v] of desired) {
        if (el.getAttribute(k) !== v) {
          el.setAttribute(k, v);
        }
      }
      appliedNodeDecoAttrs.set(el, new Set(desired.keys()));
    }
  };

  const syncAfterDom = (forceRo = isReadOnlyState, withDeco = true) => {
    syncForeignSurfaces();
    syncRuntimeNodeDecorations();
    if (forceRo) syncWidgetContentReadOnly(isReadOnlyState);
    if (withDeco) syncDecorations();
  };

  const initialChunks = editor.read.chunks(root);
  const initialChildren =
    slotView.isVirtualized && initialChunks ? [] : editor.read.children(root);
  if (!adopt) host.appendChild(editable);
  for (
    let rn: Node = editable.getRootNode();
    rn.nodeType === 11;
    rn = (rn as ShadowRoot).host.getRootNode()
  ) {
    const sr = rn as ShadowRoot;
    if (!sr.host) break;
    registerClosedShadowRoot(sr.host, sr);
  }
  const scrollTarget =
    options.scrollContainer ?? (adopt ? editable.parentElement : host);
  const attachSlotView = () => slotView.attach?.(editable, scrollTarget);
  if (slotView.isVirtualized) attachSlotView();
  if (adopt && !slotView.isVirtualized && slotView.adoptAll) {
    slotView.adoptAll(initialChildren, resolveKey, initialChunks);
  } else {
    slotView.mountAll(initialChildren, resolveKey, initialChunks);
  }
  if (!slotView.isVirtualized) attachSlotView();
  syncAfterDom(isReadOnlyState || adopt);

  const inputOptions =
    isReadOnlyState === Boolean(options.readOnly) && root === options.root
      ? options
      : { ...options, readOnly: isReadOnlyState, root };
  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    inputOptions
  );

  const mountedViewEntry: MountedViewEntry = {
    editable,
    editor,
    getBlockElement: slotView.getBlockElement,
    host,
    isReadOnly: () => isReadOnlyState,
    resolveDOMPoint: (point, preferAfterBoundary) =>
      resolvePointToDOM(point, preferAfterBoundary),
    resolveDOMRange: (range) => resolveRangeToDOM(range),
    reveal: (target, scrollOpts) =>
      reveal(target, scrollOpts as MountScrollIntoViewOptions | undefined),
    root,
    scrollContainer: scrollTarget,
    syncSelectionToDOM: (track, forceResetRanges) =>
      inputController.syncSelectionToDOM(track, forceResetRanges),
  };
  const unregisterMountedView = registerMountedView(mountedViewEntry);
  const unregisterCoreMountedView = registerCoreMountedView(editor, root);
  const dragRuntimeHandle = attachDragRuntime(editable, editor, {
    isReadOnly: () => isReadOnlyState,
    root,
    scrollContainer: scrollTarget,
    syncSelectionToDOM: (track, forceResetRanges) =>
      inputController.syncSelectionToDOM(track, forceResetRanges),
    view: mountedViewEntry,
  });

  const getDeepestActiveElement = (startDoc: Document): Element | null => {
    let active: Element | null = startDoc.activeElement;
    const seen = new Set<Element>();
    while (active && !seen.has(active)) {
      seen.add(active);
      if (active.shadowRoot?.activeElement) {
        active = active.shadowRoot.activeElement;
        continue;
      }
      if (active.tagName === 'IFRAME') {
        try {
          const frameActive = (active as HTMLIFrameElement).contentDocument
            ?.activeElement;
          if (frameActive) {
            active = frameActive;
            continue;
          }
        } catch {
          // Ignore cross-origin iframes.
        }
      }
      break;
    }
    return active;
  };

  const isViewContainedIn = (
    inner: MountedViewEntry,
    outer: MountedViewEntry
  ): boolean => {
    if (inner === outer) return false;
    if (outer.editable.contains(inner.editable)) return true;
    // Check if `inner` lives inside a same-origin iframe contained in `outer.editable`.
    try {
      const frameEl = inner.editable.ownerDocument.defaultView?.frameElement;
      if (frameEl && outer.editable.contains(frameEl)) return true;
    } catch {
      // Ignore cross-origin frame access.
    }
    return false;
  };

  const isViewFocused = (v: MountedViewEntry): boolean => {
    const rn = v.editable.getRootNode();
    const active =
      rn.nodeType === 11
        ? (rn as ShadowRoot).activeElement
        : v.editable.ownerDocument.activeElement;
    return (
      active === v.editable || Boolean(active && v.editable.contains(active))
    );
  };

  const findDOMNodeInView = (
    view: MountedViewEntry,
    target: unknown
  ): HTMLElement | null => {
    const viewRoot = view.root;
    const keyStr =
      typeof target === 'string' || typeof target === 'number'
        ? String(target)
        : null;
    if (keyStr !== null) {
      const directEl =
        view.editable.querySelector<HTMLElement>(
          `[data-editor-node-key="${keyStr}"],[data-node-key="${keyStr}"]`
        ) ??
        view.editable.querySelector<HTMLElement>(
          `[data-widget-key="${keyStr}"]`
        );
      if (directEl) return directEl;
    }
    const resolvedEntry =
      keyStr !== null
        ? editor.read.nodes.get(
            target as any,
            viewRoot !== undefined ? { root: viewRoot } : undefined
          )
        : null;
    const p = Array.isArray(target)
      ? (target as Path)
      : resolvedEntry
        ? resolvedEntry[1]
        : target && typeof target === 'object'
          ? editor.read.nodes.path(target as Descendant, viewRoot)
          : null;
    if (!p?.length) return null;
    const node = editor.read.node(p, viewRoot);
    if (!node) return null;
    if (resolvedEntry && node !== resolvedEntry[0]) {
      return null;
    }
    if (
      target &&
      typeof target === 'object' &&
      !Array.isArray(target) &&
      node !== target
    ) {
      return null;
    }
    const blockEl = view.getBlockElement(p[0]);
    if (!blockEl) return null;
    if (p.length === 1) {
      const wKey = blockEl.getAttribute('data-widget-key');
      if (wKey && !blockEl.hasAttribute('data-editor-node-key')) {
        const safeKey =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(wKey)
            : wKey.replace(/["\\]/g, '\\$&');
        const inner = blockEl.querySelector<HTMLElement>(
          `[data-editor-node="element"][data-editor-node-key="${safeKey}"],[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
        );
        if (inner) return inner;
      }
      return blockEl;
    }
    const key = editor.read.key(node, viewRoot);
    if (key !== null) {
      const nodeKeyStr = String(key);
      const safeKey =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(nodeKeyStr)
          : nodeKeyStr.replace(/["\\]/g, '\\$&');
      const direct = blockEl.querySelector<HTMLElement>(
        `[data-editor-node-key="${safeKey}"],[data-node-key="${safeKey}"]`
      );
      if (direct) return direct;
      const widgetEl = blockEl.querySelector<HTMLElement>(
        `[data-widget-key="${safeKey}"]`
      );
      if (widgetEl) {
        return (
          widgetEl.querySelector<HTMLElement>('[data-editor-node="element"]') ??
          widgetEl
        );
      }
    }
    return blockEl;
  };

  const getRootEditor = (ed: Editor): Editor => {
    let cur = ed;
    for (let depth = 0; depth < 16; depth += 1) {
      const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
      if (!parent || parent === cur) break;
      cur = parent;
    }
    return cur;
  };
  const isSameRootEditor = (target: unknown, ed: Editor): boolean => {
    if (target === ed) return true;
    if (!target || typeof target !== 'object') return false;
    const targetInternals = EDITOR_INTERNALS.get(target as Editor);
    if (!targetInternals) return false;
    const edInternals = EDITOR_INTERNALS.get(ed);
    if (
      edInternals &&
      targetInternals.getRawSession() === edInternals.getRawSession()
    ) {
      return true;
    }
    return getRootEditor(target as Editor) === getRootEditor(ed);
  };

  const findDOMNodeForTarget = (target: unknown): HTMLElement | null => {
    if (target instanceof HTMLElement) return target;
    if (target === editor || isSameRootEditor(target, editor)) {
      const views = getMountedViewsForEditor(editor);
      const deepestActive = getDeepestActiveElement(doc);
      const focusedViews: MountedViewEntry[] = [];
      for (const v of views) {
        if (
          (deepestActive &&
            (v.editable === deepestActive ||
              v.editable.contains(deepestActive))) ||
          isViewFocused(v)
        ) {
          focusedViews.push(v);
        }
      }
      if (focusedViews.length > 0) {
        let deepest = focusedViews[0];
        for (let i = 1; i < focusedViews.length; i += 1) {
          const cand = focusedViews[i];
          if (isViewContainedIn(cand, deepest)) {
            deepest = cand;
          } else if (
            deepestActive &&
            (cand.editable === deepestActive ||
              cand.editable.contains(deepestActive)) &&
            !(
              deepest.editable === deepestActive ||
              deepest.editable.contains(deepestActive)
            )
          ) {
            deepest = cand;
          }
        }
        return deepest.editable;
      }
      if (isSubView) return editable;
      return getLastFocusedViewForEditor(editor)?.editable ?? editable;
    }
    const localHit = findDOMNodeInView(mountedViewEntry, target);
    if (localHit) return localHit;
    for (const v of getMountedViewsForEditor(editor)) {
      if (v === mountedViewEntry) continue;
      const hit = findDOMNodeInView(v, target);
      if (hit) return hit;
    }
    return null;
  };
  const findPathForDOMNode = (domNode: unknown): Path | null => {
    if (!domNode || typeof domNode !== 'object') return null;
    const el =
      domNode instanceof HTMLElement
        ? domNode
        : (domNode as Node).parentElement;
    if (!el || !editable.contains(el)) return null;
    const nearestEditable = el.closest('[data-editor="true"]');
    if (nearestEditable && nearestEditable !== editable) return null;
    const keyedEl = el.closest<HTMLElement>(
      '[data-editor-node="element"][data-editor-node-key], [data-widget-key]'
    );
    if (keyedEl && editable.contains(keyedEl)) {
      const keyedEditable = keyedEl.closest('[data-editor="true"]');
      if (!keyedEditable || keyedEditable === editable) {
        const rawKey =
          keyedEl.getAttribute('data-editor-node-key') ??
          keyedEl.getAttribute('data-widget-key');
        if (rawKey !== null && rawKey !== '') {
          const resolvedPath = editor.read.nodes.path(rawKey, root);
          if (resolvedPath) return resolvedPath;
        }
      }
    }
    for (let i = 0, n = editor.read.blockCount(root); i < n; i += 1) {
      const b = slotView.getBlockElement(i);
      if (b && (b === el || b.contains(el))) return [i];
    }
    return null;
  };
  const normalizeTargetRoot = (raw: unknown): string | undefined =>
    typeof raw === 'string' && raw.length > 0 && raw !== 'main'
      ? raw
      : undefined;

  const findViewForRoot = (
    targetRoot: string | undefined
  ): MountedViewEntry | undefined => {
    const views = getMountedViewsForEditor(editor);
    const matching = views.filter((v) => v.root === targetRoot);
    if (matching.length === 0) return undefined;
    return matching.find((v) => isViewFocused(v)) ?? matching[0];
  };

  const resolvePointToDOM = (
    point: unknown,
    preferAfterBoundary = false
  ): { readonly node: Node; readonly offset: number } | null => {
    if (!hasKeys(point, 'path', 'offset')) return null;
    const targetRoot = normalizeTargetRoot(
      (point as { readonly root?: unknown }).root
    );
    if (targetRoot !== root) {
      const targetView = findViewForRoot(targetRoot);
      if (targetView && targetView !== mountedViewEntry) {
        return targetView.resolveDOMPoint?.(point, preferAfterBoundary) ?? null;
      }
      return null;
    }
    const domPt = resolveDomPoint(
      point as unknown as Point,
      preferAfterBoundary
    );
    return domPt ? { node: domPt[0], offset: domPt[1] } : null;
  };
  const compareModelPoints = (a: Point, b: Point): number => {
    const len = Math.min(a.path.length, b.path.length);
    for (let i = 0; i < len; i += 1) {
      if (a.path[i] !== b.path[i]) return a.path[i] - b.path[i];
    }
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.offset - b.offset;
  };
  const resolveRangeToDOM = (range: unknown): Range | null => {
    if (!hasKeys(range, 'anchor', 'focus')) return null;
    if (
      !hasKeys(range.anchor, 'path', 'offset') ||
      !hasKeys(range.focus, 'path', 'offset')
    ) {
      return null;
    }
    const aPt = range.anchor as unknown as Point;
    const fPt = range.focus as unknown as Point;
    const targetRoot = normalizeTargetRoot(
      (range as { readonly root?: unknown }).root ?? aPt.root ?? fPt.root
    );
    if (targetRoot !== root) {
      const targetView = findViewForRoot(targetRoot);
      if (targetView && targetView !== mountedViewEntry) {
        return targetView.resolveDOMRange?.(range) ?? null;
      }
      return null;
    }
    const cmp = compareModelPoints(aPt, fPt);
    const collapsed = cmp === 0;
    const [startPt, endPt] = cmp <= 0 ? [aPt, fPt] : [fPt, aPt];
    const start = resolvePointToDOM(
      targetRoot !== undefined && startPt.root === undefined
        ? { ...startPt, root: targetRoot }
        : startPt,
      !collapsed
    );
    const end = resolvePointToDOM(
      targetRoot !== undefined && endPt.root === undefined
        ? { ...endPt, root: targetRoot }
        : endPt,
      false
    );
    if (!start || !end) return null;
    try {
      const domRange = doc.createRange();
      domRange.setStart(start.node, start.offset);
      domRange.setEnd(end.node, end.offset);
      return domRange;
    } catch {
      return null;
    }
  };
  const isFocused = () => {
    if (isViewFocused(mountedViewEntry)) return true;
    if (isSubView) {
      for (const v of getMountedViewsForEditor(editor)) {
        if (
          v !== mountedViewEntry &&
          isViewContainedIn(v, mountedViewEntry) &&
          isViewFocused(v)
        ) {
          return true;
        }
      }
      return false;
    }
    for (const v of getMountedViewsForEditor(editor)) {
      if (v !== mountedViewEntry && isViewFocused(v)) return true;
    }
    return false;
  };
  const resolveNode: DOMHostPortApi['resolveNode'] = (domNode) => {
    const p = findPathForDOMNode(domNode);
    return p ? editor.read.node(p, root) : null;
  };
  const resolvePoint: DOMHostPortApi['resolvePoint'] = (domNode, offset) => {
    const p = findPathForDOMNode(domNode);
    return p ? { offset, path: [...p, 0] } : null;
  };
  const findFirstLeafPointInNode = (node: Descendant, path: Path): Point => {
    if (isTextNode(node)) return { offset: 0, path };
    if (isElementNode(node) && node.children.length > 0) {
      return findFirstLeafPointInNode(node.children[0], [...path, 0]);
    }
    return { offset: 0, path };
  };
  const findLastLeafPointInNode = (node: Descendant, path: Path): Point => {
    if (isTextNode(node)) return { offset: node.text.length, path };
    if (isElementNode(node) && node.children.length > 0) {
      const lastIdx = node.children.length - 1;
      return findLastLeafPointInNode(node.children[lastIdx], [
        ...path,
        lastIdx,
      ]);
    }
    return { offset: 0, path };
  };
  const toEventTextRange = (pt: Point) => {
    const rooted: Point = root !== undefined ? { ...pt, root } : pt;
    return {
      anchor: rooted,
      focus: rooted,
      kind: 'text' as const,
      ...(root !== undefined ? { root } : {}),
    };
  };
  const findEventRange: DOMHostPortApi['findEventRange'] = (event) => {
    const ev = event as {
      readonly clientX?: unknown;
      readonly clientY?: unknown;
      readonly target?: unknown;
    } | null;
    const hasCoords =
      typeof ev?.clientX === 'number' &&
      typeof ev?.clientY === 'number' &&
      Number.isFinite(ev.clientX) &&
      Number.isFinite(ev.clientY);

    if (hasCoords) {
      const x = ev.clientX;
      const y = ev.clientY;
      const blockCount = editor.read.blockCount(root);
      let blockAtYIdx = -1;
      let blockAtYEl: HTMLElement | null = null;
      let firstMountedIdx = -1;
      let firstMountedEl: HTMLElement | null = null;
      let firstMountedTop = Number.POSITIVE_INFINITY;
      let lastMountedIdx = -1;
      let lastMountedEl: HTMLElement | null = null;
      let lastMountedBottom = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < blockCount; i += 1) {
        const bEl = slotView.getBlockElement(i);
        if (!bEl || !bEl.isConnected) continue;
        const bRect = bEl.getBoundingClientRect();
        if (bRect.height <= 0 && bRect.width <= 0) continue;
        if (firstMountedIdx === -1) {
          firstMountedIdx = i;
          firstMountedEl = bEl;
          firstMountedTop = bRect.top;
        }
        lastMountedIdx = i;
        lastMountedEl = bEl;
        lastMountedBottom = bRect.bottom;
        if (y >= bRect.top - 2 && y <= bRect.bottom + 2) {
          blockAtYIdx = i;
          blockAtYEl = bEl;
          break;
        }
      }
      if (blockAtYIdx === -1) {
        if (firstMountedEl && y < firstMountedTop) {
          blockAtYIdx = firstMountedIdx;
          blockAtYEl = firstMountedEl;
        } else if (lastMountedEl && y > lastMountedBottom) {
          blockAtYIdx = lastMountedIdx;
          blockAtYEl = lastMountedEl;
        }
      }

      let probeX = x;
      let lineMinLeft: number | null = null;
      const blockNode = blockAtYIdx >= 0 ? blockAt(blockAtYIdx) : null;
      const isNonVoidBlock = Boolean(
        blockNode &&
        isElementNode(blockNode) &&
        !editor.kit.schema.isVoid(blockNode.type)
      );
      if (blockAtYEl && blockNode && isNonVoidBlock) {
        const lastPt = findLastLeafPointInNode(blockNode, [blockAtYIdx]);
        let lineMaxRight: number | null = null;
        let hasLineBelow = false;
        const considerRect = (r: DOMRect | null | undefined) => {
          if (!r || (r.width <= 0 && r.height <= 0)) return;
          if (y >= r.top - 4 && y <= r.bottom + 4) {
            if (lineMaxRight === null || r.right > lineMaxRight) {
              lineMaxRight = r.right;
            }
            if (lineMinLeft === null || r.left < lineMinLeft) {
              lineMinLeft = r.left;
            }
          } else if (r.top > y + 4) {
            hasLineBelow = true;
          }
        };
        const lastDom = resolveDomPoint(lastPt);
        if (lastDom) {
          try {
            const endRange = doc.createRange();
            endRange.setStart(lastDom[0], lastDom[1]);
            endRange.collapse(true);
            considerRect(
              endRange.getClientRects()[0] ?? endRange.getBoundingClientRect()
            );
          } catch {
            // ignore transient range measurement errors
          }
        }
        try {
          const contentRange = doc.createRange();
          contentRange.selectNodeContents(blockAtYEl);
          for (const r of Array.from(contentRange.getClientRects())) {
            considerRect(r);
          }
        } catch {
          // ignore range measurement errors
        }
        for (const inlineEl of blockAtYEl.querySelectorAll<HTMLElement>(
          '[data-editor-inline="true"], [data-editor-void="true"]'
        )) {
          considerRect(inlineEl.getBoundingClientRect());
        }
        if (lineMaxRight !== null && x >= lineMaxRight - 1) {
          if (!hasLineBelow) {
            return toEventTextRange(lastPt);
          }
          const bRect = blockAtYEl.getBoundingClientRect();
          probeX = Math.max(bRect.left + 1, lineMaxRight - 1);
        }
      }

      const docAny = doc as unknown as {
        caretPositionFromPoint?: (
          cx: number,
          cy: number
        ) => { readonly offset: number; readonly offsetNode: Node } | null;
        caretRangeFromPoint?: (cx: number, cy: number) => Range | null;
      };
      let domNode: Node | null = null;
      let domOff = 0;
      if (typeof docAny.caretPositionFromPoint === 'function') {
        const pos = docAny.caretPositionFromPoint(probeX, y);
        if (pos?.offsetNode && editable.contains(pos.offsetNode)) {
          domNode = pos.offsetNode;
          domOff = pos.offset;
        }
      }
      if (!domNode && typeof docAny.caretRangeFromPoint === 'function') {
        const r = docAny.caretRangeFromPoint(probeX, y);
        if (r?.startContainer && editable.contains(r.startContainer)) {
          domNode = r.startContainer;
          domOff = r.startOffset;
        }
      }
      if (domNode) {
        const domEl =
          domNode instanceof Element ? domNode : domNode.parentElement;
        const inlineVoidEl = domEl?.closest<HTMLElement>(
          '[data-editor-inline="true"][data-editor-void="true"]'
        );
        if (
          inlineVoidEl &&
          blockAtYEl &&
          blockNode &&
          isNonVoidBlock &&
          blockAtYEl.contains(inlineVoidEl)
        ) {
          const vRect = inlineVoidEl.getBoundingClientRect();
          if (x >= vRect.left + vRect.width / 2) {
            const nextSib = inlineVoidEl.nextSibling;
            const nextPt = nextSib
              ? fromDOMPoint(
                  editable,
                  blockAt,
                  nextSib,
                  0,
                  blockAtYIdx >= 0 ? blockAtYIdx : undefined
                )
              : null;
            return toEventTextRange(
              nextPt ?? findLastLeafPointInNode(blockNode, [blockAtYIdx])
            );
          }
        }
        const resolved = fromDOMPoint(
          editable,
          blockAt,
          domNode,
          domOff,
          blockAtYIdx >= 0 ? blockAtYIdx : undefined
        );
        if (resolved) return toEventTextRange(resolved);
      }

      if (blockNode && blockAtYIdx >= 0) {
        return toEventTextRange(
          lineMinLeft !== null && x <= lineMinLeft
            ? findFirstLeafPointInNode(blockNode, [blockAtYIdx])
            : findLastLeafPointInNode(blockNode, [blockAtYIdx])
        );
      }
    }

    const pt = resolvePoint(ev?.target, 0) as Point | null;
    return pt ? toEventTextRange(pt) : null;
  };
  const resolveDomEndpoint = (
    domNode: Node | null,
    offset: number,
    exactMatch?: boolean
  ): Point | null => {
    if (!domNode) return null;
    const exact = fromDOMPoint(
      editable,
      (idx) => editor.read.blockAt(idx, root),
      domNode,
      offset
    );
    if (exact) return root !== undefined ? { ...exact, root } : exact;
    if (exactMatch === true) return null;
    const fallback = resolvePoint(domNode, offset) as Point | null;
    return fallback && root !== undefined ? { ...fallback, root } : fallback;
  };
  const resolveRange = (
    domRange: unknown,
    opts?: { readonly exactMatch?: boolean }
  ) => {
    if (!domRange || typeof domRange !== 'object') return null;
    const exactMatch = opts?.exactMatch;
    const buildRange = (a: Point | null, f: Point | null) =>
      a && f
        ? {
            anchor: a,
            focus: f,
            kind: 'text' as const,
            ...(root !== undefined ? { root } : {}),
          }
        : null;
    if ('anchorNode' in domRange && 'focusNode' in domRange) {
      const sel = domRange as globalThis.Selection;
      if (sel.anchorNode && sel.focusNode) {
        const resolved = buildRange(
          resolveDomEndpoint(sel.anchorNode, sel.anchorOffset, exactMatch),
          resolveDomEndpoint(sel.focusNode, sel.focusOffset, exactMatch)
        );
        if (resolved) return resolved;
      }
      if (sel.rangeCount > 0) {
        try {
          const r = readDOMSelectionRange(sel);
          if (!r) return null;
          return buildRange(
            resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
            resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
          );
        } catch {
          return null;
        }
      }
      return null;
    }
    const r = domRange as Range;
    return buildRange(
      resolveDomEndpoint(r.startContainer, r.startOffset, exactMatch),
      resolveDomEndpoint(r.endContainer, r.endOffset, exactMatch)
    );
  };
  let repairTextHosts: (() => void) | null = null;

  const revealVirtualBlockIfOffscreen = (blockIdx: number): boolean => {
    if (!slotView.isVirtualized || !slotView.scrollTo) return false;
    if (blockIdx < 0 || blockIdx >= editor.read.blockCount(root)) return false;
    const vSlot = slotView as typeof slotView & {
      readonly getBlockOffset?: (index: number) => {
        readonly height: number;
        readonly offset: number;
      };
      readonly getViewportMetrics?: () => {
        readonly scrollTop: number;
        readonly viewportHeight: number;
      };
    };
    const metrics = vSlot.getBlockOffset?.(blockIdx);
    const vp = vSlot.getViewportMetrics?.();
    if (!metrics || !vp) return false;
    const mountedEl = slotView.getBlockElement(blockIdx);
    const offscreen =
      !mountedEl ||
      metrics.offset < vp.scrollTop ||
      metrics.offset + metrics.height > vp.scrollTop + vp.viewportHeight;
    if (!offscreen) return false;
    const targetTop = Math.max(
      0,
      Math.round(
        metrics.offset - Math.max(0, (vp.viewportHeight - metrics.height) / 3)
      )
    );
    slotView.scrollTo(targetTop);
    repairTextHosts?.();
    return true;
  };

  const resolvePrimaryScrollContainer = (): HTMLElement | null => {
    if (options.scrollContainer) return options.scrollContainer;
    const win = doc.defaultView;
    if (win && typeof win.getComputedStyle === 'function') {
      let cur: HTMLElement | null = adopt ? editable : host;
      while (cur && cur !== doc.body && cur !== doc.documentElement) {
        const ov = win.getComputedStyle(cur).overflowY;
        if (
          (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
          cur.scrollHeight > cur.clientHeight
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
    return scrollTarget ?? null;
  };

  const scrollTargetIntoView = (
    target: unknown,
    targetEl: HTMLElement,
    scrollOpts?: MountScrollIntoViewOptions
  ): void => {
    let startElement: Element = targetEl;
    let rect: DOMRect | null = null;
    const pickRangeRect = (domRange: Range): DOMRect | null => {
      if (typeof domRange.getClientRects === 'function') {
        const rects = Array.from(domRange.getClientRects());
        for (const r of rects) {
          if (isUsableMountScrollRect(r)) return r;
        }
      }
      if (typeof domRange.getBoundingClientRect === 'function') {
        const r = domRange.getBoundingClientRect();
        if (isUsableMountScrollRect(r)) return r;
      }
      return null;
    };
    if (hasKeys(target, 'anchor', 'focus')) {
      const domRange = resolveRangeToDOM(target);
      if (domRange) {
        const sc = domRange.startContainer;
        const el = sc instanceof Element ? sc : sc.parentElement;
        if (el) startElement = el;
        rect = pickRangeRect(domRange);
        if (!rect && el && typeof el.getBoundingClientRect === 'function') {
          const elRect = el.getBoundingClientRect();
          if (isUsableMountScrollRect(elRect)) rect = elRect;
        }
      }
    } else if (hasKeys(target, 'path', 'offset')) {
      const pt = resolvePointToDOM(target);
      if (pt) {
        const el = pt.node instanceof Element ? pt.node : pt.node.parentElement;
        if (el) startElement = el;
        try {
          const domRange = doc.createRange();
          domRange.setStart(pt.node, pt.offset);
          domRange.collapse(true);
          rect = pickRangeRect(domRange);
        } catch {
          // Fall back to element bounding rect.
        }
        if (!rect && el && typeof el.getBoundingClientRect === 'function') {
          const elRect = el.getBoundingClientRect();
          if (isUsableMountScrollRect(elRect)) rect = elRect;
        }
      }
    }
    if (!rect && typeof targetEl.getBoundingClientRect === 'function') {
      const elRect = targetEl.getBoundingClientRect();
      if (isUsableMountScrollRect(elRect)) {
        rect = elRect;
      }
    }
    if (rect) {
      scrollMountRectIntoView({
        options: scrollOpts,
        primaryScrollElement: resolvePrimaryScrollContainer(),
        rect: toMountScrollRect(rect),
        startElement,
      });
      return;
    }
    const fallbackOpts: globalThis.ScrollIntoViewOptions =
      typeof scrollOpts === 'boolean'
        ? { block: scrollOpts ? 'start' : 'end', inline: 'nearest' }
        : {
            behavior: scrollOpts?.behavior ?? 'auto',
            block: scrollOpts?.block ?? 'nearest',
            inline: scrollOpts?.inline ?? 'nearest',
          };
    targetEl.scrollIntoView?.(fallbackOpts);
  };

  const nodeSubtreeOwnsChildRoot = (
    node: Descendant,
    targetRootName: string
  ): boolean => {
    if (!isElementNode(node)) return false;
    const cr = (node as { readonly childRoots?: unknown }).childRoots;
    if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
      const rec = cr as Record<string, unknown>;
      if (Object.hasOwn(rec, targetRootName)) return true;
      for (const v of Object.values(rec)) {
        if (v === targetRootName) return true;
      }
    }
    for (const ch of node.children) {
      if (nodeSubtreeOwnsChildRoot(ch, targetRootName)) return true;
    }
    return false;
  };

  const reveal = (
    target?: unknown,
    scrollOpts?: MountScrollIntoViewOptions
  ): boolean => {
    const shouldScroll = !(
      scrollOpts &&
      typeof scrollOpts === 'object' &&
      scrollOpts.scroll === false
    );
    const rawTargetRoot =
      target && typeof target === 'object'
        ? ((target as { readonly root?: unknown }).root ??
          (hasKeys(target, 'anchor', 'focus') &&
          target.anchor &&
          typeof target.anchor === 'object'
            ? (target.anchor as { readonly root?: unknown }).root
            : undefined))
        : undefined;
    const normTargetRoot =
      typeof rawTargetRoot === 'string' &&
      rawTargetRoot.length > 0 &&
      rawTargetRoot !== 'main'
        ? rawTargetRoot
        : undefined;

    if (normTargetRoot !== undefined && normTargetRoot !== root) {
      const mountedNested = getMountedViewsForEditor(editor).find(
        (v) => v.root === normTargetRoot
      );
      if (mountedNested && mountedNested !== mountedViewEntry) {
        return Boolean(mountedNested.reveal?.(target, scrollOpts));
      }
      const rootChildren = editor.read.children(root);
      let ownerIdx = -1;
      for (let i = 0; i < rootChildren.length; i += 1) {
        if (nodeSubtreeOwnsChildRoot(rootChildren[i], normTargetRoot)) {
          ownerIdx = i;
          break;
        }
      }
      if (ownerIdx >= 0) {
        if (typeof liveViewport?.reveal === 'function') {
          liveViewport.reveal([ownerIdx], 'auto');
        }
        if (slotView?.isVirtualized) {
          revealVirtualBlockIfOffscreen(ownerIdx);
        }
        if (shouldScroll) {
          const ownerEl = slotView.getBlockElement(ownerIdx);
          if (ownerEl) {
            scrollTargetIntoView([ownerIdx], ownerEl, scrollOpts);
          }
        }
        const retryNested = (): boolean => {
          const nextMounted = getMountedViewsForEditor(editor).find(
            (v) => v.root === normTargetRoot
          );
          if (nextMounted && nextMounted !== mountedViewEntry) {
            nextMounted.reveal?.(target, scrollOpts);
            return true;
          }
          return false;
        };
        if (!retryNested()) {
          queueMicrotask(() => {
            if (!destroyed && !retryNested()) {
              doc.defaultView?.requestAnimationFrame?.(() => {
                if (!destroyed && !retryNested()) {
                  doc.defaultView?.requestAnimationFrame?.(() => {
                    if (!destroyed) retryNested();
                  });
                }
              });
            }
          });
        }
        return true;
      }
    }

    const targetPath: Path | null = Array.isArray(target)
      ? (target as Path)
      : hasKeys(target, 'anchor', 'focus') &&
          hasKeys(target.anchor, 'path', 'offset') &&
          Array.isArray(target.anchor.path)
        ? (target.anchor.path as Path)
        : hasKeys(target, 'path', 'offset') && Array.isArray(target.path)
          ? (target.path as Path)
          : null;
    let didReveal = false;
    if (
      targetPath &&
      targetPath.length > 0 &&
      typeof liveViewport?.reveal === 'function' &&
      liveViewport.reveal(targetPath, 'auto') === true
    ) {
      didReveal = true;
    }
    if (
      slotView?.isVirtualized &&
      targetPath &&
      typeof targetPath[0] === 'number' &&
      revealVirtualBlockIfOffscreen(targetPath[0])
    ) {
      didReveal = true;
    }
    const domEl =
      findDOMNodeForTarget(targetPath ?? target) ??
      (targetPath && typeof targetPath[0] === 'number'
        ? slotView.getBlockElement(targetPath[0])
        : null);
    if (domEl) {
      const foreignEl =
        domEl.getAttribute('data-foreign-surface') === 'external-text'
          ? domEl
          : (domEl.querySelector<HTMLElement>(
              '[data-foreign-surface="external-text"]'
            ) ??
            domEl.closest<HTMLElement>('[data-foreign-surface]') ??
            null);
      if (foreignEl) {
        const surfaceEntry = foreignSurfaces.contains(foreignEl);
        if (shouldScroll) {
          scrollTargetIntoView(target, domEl, scrollOpts);
        }
        if (typeof surfaceEntry?.onReveal === 'function') {
          const res = surfaceEntry.onReveal(target);
          return shouldScroll ? true : res === true || didReveal;
        }
        if (typeof surfaceEntry?.reveal === 'function') {
          const res = surfaceEntry.reveal(target);
          return shouldScroll ? true : res === true || didReveal;
        }
        if (
          shouldScroll &&
          typeof surfaceEntry?.scrollIntoView === 'function'
        ) {
          if (
            hasKeys(target, 'anchor', 'focus') &&
            hasKeys(target.anchor, 'path', 'offset') &&
            hasKeys(target.focus, 'path', 'offset')
          ) {
            surfaceEntry.scrollIntoView({
              anchor: Number(target.anchor.offset),
              focus: Number(target.focus.offset),
            });
          } else if (hasKeys(target, 'path', 'offset')) {
            const off = Number(target.offset);
            surfaceEntry.scrollIntoView({ anchor: off, focus: off });
          } else {
            surfaceEntry.scrollIntoView(target);
          }
          return true;
        }
      }
    }
    if (!shouldScroll) {
      return didReveal;
    }
    if (
      !scrollOpts &&
      slotView?.isVirtualized &&
      targetPath &&
      typeof targetPath[0] === 'number'
    ) {
      return true;
    }
    scrollTargetIntoView(target, domEl ?? editable, scrollOpts);
    return true;
  };

  const subtreeMatchesAnyKey = (
    node: Descendant,
    keySet: ReadonlySet<string>
  ): boolean => {
    const k = editor.read.key(node, root);
    if (k !== null && keySet.has(String(k))) return true;
    if (isElementNode(node)) {
      for (const ch of node.children) {
        if (subtreeMatchesAnyKey(ch, keySet)) return true;
      }
    }
    return false;
  };

  const subtreeHasAuthored = (node: Descendant): boolean => {
    if ((node as { readonly authored?: unknown }).authored !== undefined) {
      return true;
    }
    if (isElementNode(node)) {
      for (const ch of node.children) {
        if (subtreeHasAuthored(ch)) return true;
      }
    }
    return false;
  };

  const redrawBlocks = (keys?: ReadonlyArray<string | number>) => {
    if (destroyed) return;
    const children = editor.read.children(root);
    const keySet =
      Array.isArray(keys) && keys.length > 0 ? new Set(keys.map(String)) : null;
    const shouldRedraw = (i: number, block: Descendant): boolean => {
      if (keySet) return subtreeMatchesAnyKey(block, keySet);
      if (subtreeHasAuthored(block)) return true;
      const domEl = slotView.getBlockElement(i);
      return Boolean(
        domEl &&
        (domEl.hasAttribute('data-editor-authored-kind') ||
          domEl.hasAttribute('data-editor-authored-change') ||
          domEl.querySelector(
            '[data-editor-authored-kind], [data-editor-authored-change]'
          ) !== null)
      );
    };
    let patched = false;
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        const block = children[i];
        if (block && shouldRedraw(i, block)) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
          patched = true;
        }
      }
    } else if (slotView.getMountedCount() === children.length) {
      for (let i = 0; i < children.length; i += 1) {
        if (shouldRedraw(i, children[i])) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, children[i], SLOT_DIRTY_ALL, resolveKey);
          patched = true;
        }
      }
    }
    if (patched) {
      syncWidgets();
      syncAfterDom();
      repairTextHosts?.();
    }
  };

  domHostPort = {
    blur: () => {
      const targetView = isSubView
        ? mountedViewEntry
        : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry);
      targetView.editable.blur();
    },
    drag: dragRuntimeHandle.dragApi,
    editable: (rootName?: string) => {
      if (typeof rootName === 'string' && rootName.length > 0) {
        const norm = rootName === 'main' ? undefined : rootName;
        if (norm === root) return editable;
        for (const v of getMountedViewsForEditor(editor)) {
          if (v.root === norm) return v.editable;
        }
        return null;
      }
      return editable;
    },
    findEventRange,
    focus: (focusOpts) => {
      const preFocusSel = editor.read.selection();
      const requestedRoot =
        focusOpts && typeof focusOpts.root === 'string'
          ? focusOpts.root === 'main'
            ? undefined
            : focusOpts.root
          : undefined;
      let targetView: MountedViewEntry | null = null;
      if (focusOpts && typeof focusOpts.root === 'string') {
        targetView =
          getMountedViewsForEditor(editor).find(
            (v) => v.root === requestedRoot
          ) ?? mountedViewEntry;
      } else {
        if (preFocusSel) {
          const readPointRoot = (point: Point): string | undefined =>
            point.root;
          const rawSelRoot =
            'root' in preFocusSel && preFocusSel.root !== undefined
              ? preFocusSel.root
              : preFocusSel.kind === 'text'
                ? (readPointRoot(preFocusSel.anchor) ??
                  readPointRoot(preFocusSel.focus))
                : undefined;
          const selRoot = normalizeTargetRoot(rawSelRoot);
          if (selRoot !== root) {
            targetView =
              getMountedViewsForEditor(editor).find(
                (v) =>
                  v.root === selRoot &&
                  (isSubView
                    ? isViewContainedIn(v, mountedViewEntry)
                    : v.editable.isConnected)
              ) ?? null;
          }
        }
        if (!targetView) {
          targetView = isSubView
            ? mountedViewEntry
            : mountedViewEntry.editable.isConnected
              ? mountedViewEntry
              : (getLastFocusedViewForEditor(editor) ?? mountedViewEntry);
        }
      }
      const stopTransientSelectionChange = (ev: Event) => {
        ev.stopImmediatePropagation();
      };
      const targetDoc = targetView.editable.ownerDocument;
      const targetRootNode = targetView.editable.getRootNode();
      targetDoc.addEventListener(
        'selectionchange',
        stopTransientSelectionChange,
        true
      );
      if (targetRootNode.nodeType === 11) {
        targetRootNode.addEventListener(
          'selectionchange',
          stopTransientSelectionChange,
          true
        );
      }
      let focused = false;
      try {
        targetView.editable.focus(focusOpts);
        focused = isViewFocused(targetView) || isFocused();
        if (focused) {
          const isPreFocusTextInTarget = Boolean(
            preFocusSel &&
            preFocusSel.kind === 'text' &&
            (preFocusSel.root === 'main' ? undefined : preFocusSel.root) ===
              targetView.root
          );
          if (isPreFocusTextInTarget && preFocusSel?.kind === 'text') {
            const curSel = editor.read.selection();
            if (
              !curSel ||
              curSel.kind !== 'text' ||
              !pathEquals(curSel.anchor.path, preFocusSel.anchor.path) ||
              curSel.anchor.offset !== preFocusSel.anchor.offset ||
              !pathEquals(curSel.focus.path, preFocusSel.focus.path) ||
              curSel.focus.offset !== preFocusSel.focus.offset
            ) {
              editor.tx((t) => t.selection.set(preFocusSel), {
                origin: 'focus:restore',
              });
            }
          }
          targetView.syncSelectionToDOM(undefined, true);
          if (
            isPreFocusTextInTarget &&
            preFocusSel?.kind === 'text' &&
            targetView === mountedViewEntry &&
            !resolveDomPoint(preFocusSel.anchor)
          ) {
            const domSel =
              targetDoc.defaultView?.getSelection?.() ??
              targetDoc.getSelection?.() ??
              null;
            if (
              domSel &&
              domSel.rangeCount > 0 &&
              domSel.anchorNode &&
              targetView.editable.contains(domSel.anchorNode)
            ) {
              try {
                clearDOMSelection(domSel);
              } catch {
                // ignore transient DOM selection clearing errors
              }
            }
          }
        }
      } finally {
        targetDoc.removeEventListener(
          'selectionchange',
          stopTransientSelectionChange,
          true
        );
        if (targetRootNode.nodeType === 11) {
          targetRootNode.removeEventListener(
            'selectionchange',
            stopTransientSelectionChange,
            true
          );
        }
      }
      return focused;
    },
    isComposing: () => inputController.isComposing(),
    isFocused,
    isReadOnly: () => mountReadOnly === true,
    redrawBlocks,
    resolveDOMNode: findDOMNodeForTarget,
    resolveDOMPoint: (point: unknown, preferAfterBoundary?: boolean) => {
      const resolved = resolvePointToDOM(point, preferAfterBoundary);
      return resolved ? ([resolved.node, resolved.offset] as const) : null;
    },
    resolveDOMRange: resolveRangeToDOM,
    resolveEventRange: findEventRange,
    resolveNode,
    resolvePoint,
    resolveRange,
    resolveRangeRect: (range) => {
      const domRange =
        range && typeof (range as Range).getBoundingClientRect === 'function'
          ? (range as Range)
          : resolveRangeToDOM(range);
      if (!domRange) return null;
      const isUsableRect = (
        rect: DOMRect | null | undefined
      ): rect is DOMRect =>
        Boolean(
          rect &&
          Number.isFinite(rect.left) &&
          Number.isFinite(rect.top) &&
          Number.isFinite(rect.right) &&
          Number.isFinite(rect.bottom) &&
          (rect.width > 0 || rect.height > 0)
        );
      if (typeof domRange.getClientRects === 'function') {
        const rects = Array.from(domRange.getClientRects());
        for (const rect of rects) {
          if (isUsableRect(rect)) return rect;
        }
      }
      const boundingRect = domRange.getBoundingClientRect?.();
      return isUsableRect(boundingRect) ? boundingRect : null;
    },
    resolveWindow: () => doc.defaultView ?? null,
    reveal,
    root: () => host,
    scroll: () => resolvePrimaryScrollContainer() ?? editable,
    scrollIntoView: (
      target?: unknown,
      scrollOpts?: Record<string, unknown>
    ) => {
      reveal(target, scrollOpts);
      return () => {};
    },
    select: (target) => {
      if (target === null || (typeof target === 'object' && 'kind' in target)) {
        editor.tx((t) => t.setSelection(target as Selection | null));
      }
    },
    toDOMNode: findDOMNodeForTarget,
    toDOMRange: resolveRangeToDOM,
    toEditorRange: resolveRange,
    toNode: resolveNode,
    toPath: findPathForDOMNode,
  } as DOMHostPortApi & {
    readonly drag: DOMDragPortApi;
    readonly redrawBlocks: (keys?: ReadonlyArray<string | number>) => void;
  };

  // Wire `editor.api.dom.redrawBlocks` if not already bound.
  const apiDom = (
    editor as unknown as {
      readonly api?: {
        readonly dom?: Record<string, unknown>;
      };
    }
  ).api?.dom;
  if (
    apiDom &&
    typeof apiDom === 'object' &&
    typeof apiDom.redrawBlocks !== 'function'
  ) {
    apiDom.redrawBlocks = (keys?: ReadonlyArray<string | number>) => {
      const port = editor.getPort(DOMHostPort);
      port?.redrawBlocks?.(keys);
    };
  }

  // Wire `editor.api.dom.drag` if core created an empty placeholder object (`drag: {}`).
  const apiDomDrag = (
    editor as unknown as {
      readonly api?: {
        readonly dom?: {
          readonly drag?: Record<string, unknown>;
        };
      };
    }
  ).api?.dom?.drag;
  if (
    apiDomDrag &&
    typeof apiDomDrag === 'object' &&
    typeof apiDomDrag.start !== 'function'
  ) {
    const getDragPort = (): DOMDragPortApi | undefined =>
      editor.getPort(DOMHostPort)?.drag as DOMDragPortApi | undefined;
    apiDomDrag.start = (
      event: DragEvent,
      opts?: Parameters<DOMDragPortApi['start']>[1]
    ) => getDragPort()?.start(event, opts) ?? null;
    apiDomDrag.resolveTarget = (
      input: Parameters<DOMDragPortApi['resolveTarget']>[0],
      opts?: Parameters<DOMDragPortApi['resolveTarget']>[1]
    ) => getDragPort()?.resolveTarget(input, opts) ?? null;
    apiDomDrag.indicate = (
      target: Parameters<DOMDragPortApi['indicate']>[0]
    ) => {
      getDragPort()?.indicate(target);
    };
    apiDomDrag.readDropIndicator = () =>
      getDragPort()?.readDropIndicator() ?? null;
    apiDomDrag.subscribeDropIndicator = (listener: () => void) =>
      getDragPort()?.subscribeDropIndicator(listener) ?? (() => {});
  }
  const isMainRoot = root === undefined;
  const bindPort = (s: unknown, attach: boolean): boolean => {
    if (!domHostPort) return false;
    if (isSubView) {
      if (attach) {
        setViewLocalPort(editor, DOMHostPort, domHostPort);
        return true;
      }
      clearViewLocalPort(editor, DOMHostPort, domHostPort);
      return false;
    }
    if (!isDocumentSession(s)) return false;
    if (attach) {
      const existing = s.getPort(DOMHostPort);
      const shouldBind = isMainRoot
        ? !existing || !isReadOnlyState || existing.isReadOnly()
        : !existing || (existing.isReadOnly() && !isReadOnlyState);
      if (shouldBind) {
        s.replacePort(DOMHostPort, domHostPort);
        return true;
      }
      return false;
    }
    s.unregisterPort(DOMHostPort, domHostPort);
    return false;
  };
  let boundSession = editor.getSession();
  const portBoundOnInit = bindPort(boundSession, true);

  const refreshInjectedSpecs = (keys?: ReadonlyArray<string | number>) => {
    if (destroyed || editor.kit.injects.length === 0) return;
    if (Array.isArray(keys) && keys.length > 0) {
      redrawBlocks(keys);
      return;
    }
    const children = editor.read.children(root);
    const shouldRefreshBlock = (i: number, block: Descendant): boolean => {
      const domEl = slotView.getBlockElement(i);
      if (!domEl) return false;
      if (
        subtreeHasAuthored(block) ||
        domEl.hasAttribute('data-editor-authored-kind') ||
        domEl.hasAttribute('data-editor-authored-change') ||
        domEl.querySelector(
          '[data-editor-authored-kind], [data-editor-authored-change]'
        ) !== null
      ) {
        return true;
      }
      if (domEl.hasAttribute('data-widget-key')) return false;
      if (domEl.hasAttribute('placeholder')) return true;
      return (
        isElementNode(block) &&
        block.children.length === 1 &&
        isTextNode(block.children[0]) &&
        block.children[0].text.length === 0
      );
    };
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        const block = children[i];
        if (block && shouldRefreshBlock(i, block)) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
        }
      }
    } else if (slotView.getMountedCount() === children.length) {
      for (let i = 0; i < children.length; i += 1) {
        if (shouldRefreshBlock(i, children[i])) {
          if (slotView.isPinned?.(i, 'composition')) {
            inputController.markDeferredCompositionBlock(i);
            continue;
          }
          slotView.patchBlock(i, children[i], SLOT_DIRTY_ALL, resolveKey);
        }
      }
    }
  };
  const isEditableFocusTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof Node)) return false;
    if (target === editable) return true;
    if (!editable.contains(target)) return false;
    const el = target instanceof HTMLElement ? target : target.parentElement;
    if (!el) return false;
    const nearest = el.closest('[data-editor="true"]');
    if (nearest && nearest !== editable) return false;
    let cur: HTMLElement | null = el;
    let sawInteractiveControl = false;
    while (cur && cur !== editable) {
      if (cur.matches('button, input, textarea, select, [role="button"]')) {
        sawInteractiveControl = true;
      }
      if (cur.hasAttribute('data-foreign-surface')) return false;
      const ce = cur.getAttribute('contenteditable');
      if (ce === 'false') return false;
      if (ce === 'true' || ce === '') {
        return !sawInteractiveControl;
      }
      cur = cur.parentElement;
    }
    return !sawInteractiveControl;
  };
  const onFocus = (ev: Event) => {
    if (!isEditableFocusTarget(ev.target)) return;
    if (!isSubView) {
      setLastFocusedMountedView(mountedViewEntry);
    }
    setEditorViewState(editor, { focused: true });
    refreshInjectedSpecs();
    if (
      hasPeerViews(editor) &&
      !holdsViewCaret(editor) &&
      !inputController.isPointerPressed?.()
    ) {
      const parked = resolveParkedViewCaret(editor);
      if (parked) {
        claimViewCaret(editor, parked, { origin: 'dom:selection' });
        inputController.syncSelectionToDOM(undefined, true);
      }
    }
  };
  const onBlur = (ev: Event) => {
    if (isEditableFocusTarget((ev as FocusEvent).relatedTarget)) return;
    setEditorViewState(editor, { focused: false });
    refreshInjectedSpecs();
  };
  const onFocusOut = (ev: Event) => {
    if (isEditableFocusTarget((ev as FocusEvent).relatedTarget)) return;
    setEditorViewState(editor, { focused: false });
    refreshInjectedSpecs();
  };
  editable.addEventListener('focus', onFocus);
  editable.addEventListener('focusin', onFocus);
  editable.addEventListener('blur', onBlur);
  editable.addEventListener('focusout', onFocusOut);

  const refreshReadOnly = (notify = false) => {
    const nextRo = computeReadOnly();
    if (nextRo === isReadOnlyState) return;
    isReadOnlyState = nextRo;
    editable.setAttribute('contenteditable', ceAttr(nextRo));
    syncWidgetContentReadOnly(nextRo);
    inputController.updateReadOnly(nextRo);
    if (notify) EDITOR_INTERNALS.get(editor)?.notifyViewState?.();
  };
  if (portBoundOnInit) refreshReadOnly();

  const unsubViewState = subscribeEditorViewState(editor, () => {
    if (!destroyed) refreshReadOnly();
  });

  const unsubViewport = slotView.onViewportChange?.(() => syncAfterDom());

  let heldViewCaret = holdsViewCaret(editor);
  const unsubCommit = editor.subscribe((commit) => {
    const wasViewCaretHolder = heldViewCaret;
    if (commit.sessionSwapped) {
      bindPort(boundSession, false);
      boundSession = editor.getSession();
      bindPort(boundSession, true);
      inputController.onSessionSwapped();
    }
    inputController.invalidatePendingNativeInsert();
    const track: DOMSyncTrack = {
      node: inputController.getCachedSelectionAnchor(),
      structural: false,
      written: false,
    };
    inputController.ensurePeerTracking?.();
    const structureChanged = reconcileCommitToDOM(
      slotView,
      editor,
      commit,
      root,
      resolveKey,
      track,
      (blockIdx) => inputController.markDeferredCompositionBlock(blockIdx)
    );
    if (commit.sessionSwapped || commit.kitChanged || track.structural) {
      syncAfterDom(isReadOnlyState, false);
    } else if (hasRuntimeDecorators && commit.docChanged) {
      syncRuntimeNodeDecorations();
    }
    if (activeDecorations) syncDecorations();
    const origin = commit.meta.origin ?? '';
    const isHistoryReplay =
      origin === 'history:undo' || origin === 'history:redo';
    const isLocalUserCommit =
      isHistoryReplay ||
      (origin.startsWith('input:') && origin !== 'input:selectAll') ||
      origin.startsWith('clipboard:') ||
      origin === 'paste';
    if (
      slotView.isVirtualized &&
      isLocalUserCommit &&
      (commit.docChanged || commit.selectionChanged)
    ) {
      const sel = editor.read.selection();
      if (sel && sel.kind === 'text') {
        const anchorIdx = sel.anchor.path[0] ?? 0;
        const focusIdx = sel.focus.path[0] ?? 0;
        const targetIdx = isHistoryReplay
          ? Math.min(anchorIdx, focusIdx)
          : focusIdx;
        revealVirtualBlockIfOffscreen(targetIdx);
      }
    }
    const hasExplicitSetSelection = commit.steps.some(
      (step) => step.kind === 'setSelection'
    );
    let preservedTransformedCaret = false;
    if (
      hasPeerViews(editor) &&
      wasViewCaretHolder &&
      commit.docChanged &&
      commit.selectionChanged &&
      !hasExplicitSetSelection &&
      !holdsViewCaret(editor)
    ) {
      const liveSel = editor.read.selection();
      const liveSelRoot =
        liveSel && 'root' in liveSel && typeof liveSel.root === 'string'
          ? liveSel.root === 'main'
            ? undefined
            : liveSel.root
          : undefined;
      if (liveSel && liveSel.kind === 'text' && liveSelRoot === root) {
        claimViewCaret(editor, liveSel, { origin: 'dom:selection' });
        inputController.onOwnCaretPreserved?.();
        preservedTransformedCaret = true;
      }
    }
    if (
      (commit.selectionChanged || structureChanged) &&
      commit.meta.origin !== 'dom:selection' &&
      commit.meta.origin !== 'footnote:focus-definition' &&
      !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress
    ) {
      if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
        inputController.syncSelectionToDOM(track, preservedTransformedCaret);
        if (isLocalUserCommit) {
          (
            inputController as typeof inputController & {
              readonly ensureCodeBlockSelectionVisible?: () => void;
            }
          ).ensureCodeBlockSelectionVisible?.();
        }
      } else if (
        (track.written || structureChanged) &&
        isViewFocused(mountedViewEntry)
      ) {
        const parked = resolveParkedViewCaret(editor);
        if (
          parked &&
          parked.kind === 'text' &&
          (!inputController.isPointerPressed?.() ||
            (track.written &&
              !track.structural &&
              inputController.captureUnclaimedPress?.() === true))
        ) {
          inputController.syncSelectionToDOM(track, false, parked);
        }
      }
    }
    heldViewCaret = holdsViewCaret(editor);
  });

  // Subscribe browser handle AFTER the DOM reconciler so text-host repairs see fresh DOM.
  const detachBrowserHandle =
    typeof globalThis !== 'undefined' &&
    (globalThis as Record<string, unknown>).__plateBrowserHandleInstalled ===
      true
      ? attachBrowserHandle({
          clearNonTextFocusGuard: () =>
            inputController.clearNonTextFocusGuard?.(),
          domSpec,
          editable,
          editor,
          flush: () => {
            if (destroyed) return;
            slotView.mountAll(
              editor.read.children(root),
              resolveKey,
              editor.read.chunks(root)
            );
            syncAfterDom();
            repairTextHosts?.();
            if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
              inputController.syncSelectionToDOM();
            } else if (
              isViewFocused(mountedViewEntry) &&
              !inputController.isPointerPressed?.()
            ) {
              const parked = resolveParkedViewCaret(editor);
              if (parked && parked.kind === 'text') {
                inputController.syncSelectionToDOM(undefined, false, parked);
              }
            }
          },
          foreignSurfaces,
          hasPendingDOMSelectionImport: () =>
            inputController.hasPendingDOMSelectionImport?.() === true,
          registerTextHostRepair: (fn) => {
            repairTextHosts = fn;
          },
          root,
          slotView,
          syncSelectionToDOM: () => {
            if (!hasPeerViews(editor) || holdsViewCaret(editor)) {
              inputController.syncSelectionToDOM();
            } else if (
              isViewFocused(mountedViewEntry) &&
              !inputController.isPointerPressed?.()
            ) {
              const parked = resolveParkedViewCaret(editor);
              if (parked && parked.kind === 'text') {
                inputController.syncSelectionToDOM(undefined, false, parked);
              }
            }
          },
        })
      : null;

  if (options.autoFocus) {
    editable.focus();
  }

  const refreshInPlace = () => {
    if (destroyed) return;
    const children = editor.read.children(root);
    const chunks = editor.read.chunks(root);
    let patched = false;
    if (slotView.isVirtualized && slotView.getMountedBlockIndices) {
      for (const i of [...slotView.getMountedBlockIndices()]) {
        const block = children[i];
        if (!block) continue;
        if (slotView.isPinned?.(i, 'composition')) {
          inputController.markDeferredCompositionBlock(i);
          continue;
        }
        slotView.patchBlock(i, block, SLOT_DIRTY_ALL, resolveKey);
        patched = true;
      }
    } else if (slotView.getMountedCount() === children.length) {
      for (let i = 0; i < children.length; i += 1) {
        if (slotView.isPinned?.(i, 'composition')) {
          inputController.markDeferredCompositionBlock(i);
          continue;
        }
        slotView.patchBlock(i, children[i], SLOT_DIRTY_ALL, resolveKey);
        patched = true;
      }
    } else {
      if (inputController.isComposing()) {
        const curSel = editor.read.selection();
        if (curSel?.kind === 'text') {
          inputController.markDeferredCompositionBlock(
            curSel.anchor.path[0] ?? 0
          );
        }
        return;
      }
      slotView.mountAll(children, resolveKey, chunks);
      patched = true;
    }
    if (patched) {
      syncWidgets();
      syncAfterDom();
      if (!inputController.isComposing()) {
        repairTextHosts?.();
      }
      inputController.syncSelectionToDOM();
    }
  };

  const decoratorCleanups: Array<() => void> = [];
  if (hasRuntimeDecorators) {
    for (const entry of runtimeDecorators) {
      const dec = entry.decorate as
        | {
            readonly observe?: (ctx: {
              readonly editor: Editor;
              readonly refresh: (opts?: unknown) => void;
            }) => (() => void) | void;
          }
        | undefined;
      if (dec && typeof dec.observe === 'function') {
        try {
          const unsub = dec.observe({
            editor,
            refresh: refreshInPlace,
          });
          if (typeof unsub === 'function') decoratorCleanups.push(unsub);
        } catch {
          // isolate decorator observer setup errors
        }
      }
    }
  }

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const cleanup of decoratorCleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // Ignore decorator cleanup failures during unmount.
        }
      }
      editable.removeEventListener('focus', onFocus);
      editable.removeEventListener('focusin', onFocus);
      editable.removeEventListener('blur', onBlur);
      editable.removeEventListener('focusout', onFocusOut);
      bindPort(boundSession, false);
      dragRuntimeHandle.destroy();
      unregisterCoreMountedView();
      unregisterMountedView();
      detachBrowserHandle?.();
      inputController.destroy();
      unsubViewState();
      unsubCommit();
      unsubViewport?.();
      decorationDriver?.destroy();
      decorationDriver = null;
      appliedNodeDecoAttrs.clear();
      for (const dispose of autoForeignDisposers.values()) dispose();
      autoForeignDisposers.clear();
      slotView.destroy?.();
      if (!adopt) {
        editable.replaceChildren();
        editable.remove();
      }
    },
    dom: editable,
    flush: refreshInPlace,
    focus: (focusOpts) => {
      if (!destroyed) editable.focus(focusOpts);
    },
    foreignSurfaces,
    getActiveHoles: () => slotView.getActiveHoles?.() ?? new Map(),
    getBlockElement: slotView.getBlockElement,
    getMountedCount: slotView.getMountedCount,
    getSelection: editor.read.selection,
    highlightsAtPoint: (x, y) =>
      decorationDriver?.highlightsAtPoint?.(x, y) ?? [],
    pinBlock: (index, reason) => slotView.pinBlock?.(index, reason),
    scrollTo: (scrollTop) => {
      if (slotView.scrollTo) slotView.scrollTo(scrollTop);
      else {
        const scroller = options.scrollContainer ?? editable.parentElement;
        if (scroller) scroller.scrollTop = scrollTop;
      }
    },
    syncWidgets,
    unpinBlock: (index, reason) => slotView.unpinBlock?.(index, reason),
    updateOptions: (patch) => {
      if (destroyed) return;
      if ('readOnly' in patch) {
        mountReadOnly =
          patch.readOnly !== undefined ? Boolean(patch.readOnly) : undefined;
        refreshReadOnly(true);
      }
      if ('nodeSelectionFocus' in patch) {
        (
          inputController as typeof inputController & {
            readonly updateNodeSelectionFocus?: (next: unknown) => void;
          }
        ).updateNodeSelectionFocus?.(
          (patch as { readonly nodeSelectionFocus?: unknown })
            .nodeSelectionFocus
        );
      }
      applyVisualPatch(patch, false);
      if ('onPasteResult' in patch) {
        inputController.updatePasteResult?.(patch.onPasteResult);
      }
      if ('onSemanticClick' in patch) {
        inputController.updateSemanticClick(patch.onSemanticClick);
      }
      if ('decorations' in patch) {
        activeDecorations = patch.decorations;
        syncDecorations();
      }
      if ('viewport' in patch) {
        liveViewport = patch.viewport;
      }
    },
  };
}
