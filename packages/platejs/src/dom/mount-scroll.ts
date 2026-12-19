import { readEditableDOMSelectionRange } from './selection-writes';

export type MountScrollRect = {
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

export type MountScrollIntoViewOptions =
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

export const isUsableMountScrollRect = (
  r: DOMRect | DOMRectReadOnly
): boolean =>
  r.width > 0 ||
  r.height > 0 ||
  r.x !== 0 ||
  r.y !== 0 ||
  r.top !== 0 ||
  r.left !== 0 ||
  r.bottom !== 0 ||
  r.right !== 0;

export const toMountScrollRect = (
  r: DOMRect | DOMRectReadOnly
): MountScrollRect => ({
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

export const scrollMountRectIntoView = ({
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

const hasKeysLocal = (
  v: unknown,
  a: string,
  b: string
): v is Readonly<Record<string, unknown>> =>
  Boolean(v && typeof v === 'object' && a in v && b in v);

export function scrollTargetElementIntoView(params: {
  readonly doc: Document;
  readonly resolvePointToDOM: (
    point: unknown
  ) => { readonly node: Node; readonly offset: number } | null;
  readonly resolvePrimaryScrollContainer: () => Element | null;
  readonly resolveRangeToDOM: (range: unknown) => Range | null;
  readonly scrollOpts?: MountScrollIntoViewOptions;
  readonly target: unknown;
  readonly targetEl: HTMLElement;
}): void {
  const {
    doc,
    resolvePointToDOM,
    resolvePrimaryScrollContainer,
    resolveRangeToDOM,
    scrollOpts,
    target,
    targetEl,
  } = params;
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
  if (hasKeysLocal(target, 'anchor', 'focus')) {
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
  } else if (hasKeysLocal(target, 'path', 'offset')) {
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
}

const nodeSubtreeOwnsChildRoot = (
  node: unknown,
  targetRootName: string
): boolean => {
  if (
    !node ||
    typeof node !== 'object' ||
    !Array.isArray((node as { readonly children?: unknown }).children)
  ) {
    return false;
  }
  const cr = (node as { readonly childRoots?: unknown }).childRoots;
  if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
    const rec = cr as Record<string, unknown>;
    if (Object.hasOwn(rec, targetRootName)) return true;
    for (const v of Object.values(rec)) {
      if (v === targetRootName) return true;
    }
  }
  for (const ch of (node as { readonly children: readonly unknown[] })
    .children) {
    if (nodeSubtreeOwnsChildRoot(ch, targetRootName)) return true;
  }
  return false;
};

export interface RevealInMountArgs {
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly findDOMNodeForTarget: (target: unknown) => HTMLElement | null;
  readonly foreignSurfaces: {
    readonly contains: (target: EventTarget | null) =>
      | {
          readonly onReveal?: (target: unknown) => unknown;
          readonly reveal?: (target: unknown) => unknown;
          readonly scrollIntoView?: (target: unknown) => void;
        }
      | null
      | undefined;
  };
  readonly getBlockElement: (idx: number) => HTMLElement | null;
  readonly getMountedViews: () => ReadonlyArray<{
    readonly reveal?: (
      target: unknown,
      scrollOpts?: MountScrollIntoViewOptions
    ) => unknown;
    readonly root: string | undefined;
  }>;
  readonly getRootChildren: () => readonly unknown[];
  readonly isDestroyed: () => boolean;
  readonly isVirtualized: boolean;
  readonly liveViewport:
    | {
        readonly reveal?: (
          path: readonly number[],
          align?: 'auto' | 'center' | 'end' | 'start'
        ) => unknown;
      }
    | undefined;
  readonly mountedViewEntry: unknown;
  readonly resolvePointToDOM: (
    target: unknown
  ) => { readonly node: Node; readonly offset: number } | null;
  readonly resolvePrimaryScrollContainer: () => HTMLElement | null;
  readonly resolveRangeToDOM: (target: unknown) => Range | null;
  readonly revealVirtualBlockIfOffscreen: (idx: number) => boolean;
  readonly root: string | undefined;
  readonly scrollOpts: MountScrollIntoViewOptions | undefined;
  readonly target: unknown;
}

export function revealInMount(args: RevealInMountArgs): boolean {
  const {
    doc,
    editable,
    findDOMNodeForTarget,
    foreignSurfaces,
    getBlockElement,
    getMountedViews,
    getRootChildren,
    isDestroyed,
    isVirtualized,
    liveViewport,
    mountedViewEntry,
    resolvePointToDOM,
    resolvePrimaryScrollContainer,
    resolveRangeToDOM,
    revealVirtualBlockIfOffscreen,
    root,
    scrollOpts,
    target,
  } = args;
  const scrollTarget = (t: unknown, el: HTMLElement) =>
    scrollTargetElementIntoView({
      doc,
      resolvePointToDOM,
      resolvePrimaryScrollContainer,
      resolveRangeToDOM,
      scrollOpts,
      target: t,
      targetEl: el,
    });
  const shouldScroll = !(
    scrollOpts &&
    typeof scrollOpts === 'object' &&
    scrollOpts.scroll === false
  );
  const rawTargetRoot =
    target && typeof target === 'object'
      ? ((target as { readonly root?: unknown }).root ??
        (hasKeysLocal(target, 'anchor', 'focus') &&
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
    const mountedNested = getMountedViews().find(
      (v) => v.root === normTargetRoot
    );
    if (mountedNested && mountedNested !== mountedViewEntry) {
      return Boolean(mountedNested.reveal?.(target, scrollOpts));
    }
    const rootChildren = getRootChildren();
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
      if (isVirtualized) {
        revealVirtualBlockIfOffscreen(ownerIdx);
      }
      if (shouldScroll) {
        const ownerEl = getBlockElement(ownerIdx);
        if (ownerEl) scrollTarget([ownerIdx], ownerEl);
      }
      const retryNested = (): boolean => {
        const nextMounted = getMountedViews().find(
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
          if (!isDestroyed() && !retryNested()) {
            doc.defaultView?.requestAnimationFrame?.(() => {
              if (!isDestroyed() && !retryNested()) {
                doc.defaultView?.requestAnimationFrame?.(() => {
                  if (!isDestroyed()) retryNested();
                });
              }
            });
          }
        });
      }
      return true;
    }
  }

  const targetPath: readonly number[] | null = Array.isArray(target)
    ? (target as readonly number[])
    : hasKeysLocal(target, 'anchor', 'focus') &&
        hasKeysLocal(target.anchor, 'path', 'offset') &&
        Array.isArray(target.anchor.path)
      ? (target.anchor.path as readonly number[])
      : hasKeysLocal(target, 'path', 'offset') && Array.isArray(target.path)
        ? (target.path as readonly number[])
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
    isVirtualized &&
    targetPath &&
    typeof targetPath[0] === 'number' &&
    revealVirtualBlockIfOffscreen(targetPath[0])
  ) {
    didReveal = true;
  }
  const domEl =
    findDOMNodeForTarget(targetPath ?? target) ??
    (targetPath && typeof targetPath[0] === 'number'
      ? getBlockElement(targetPath[0])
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
      if (shouldScroll) scrollTarget(target, domEl);
      if (typeof surfaceEntry?.onReveal === 'function') {
        const res = surfaceEntry.onReveal(target);
        return shouldScroll ? true : res === true || didReveal;
      }
      if (typeof surfaceEntry?.reveal === 'function') {
        const res = surfaceEntry.reveal(target);
        return shouldScroll ? true : res === true || didReveal;
      }
      if (shouldScroll && typeof surfaceEntry?.scrollIntoView === 'function') {
        if (
          hasKeysLocal(target, 'anchor', 'focus') &&
          hasKeysLocal(target.anchor, 'path', 'offset') &&
          hasKeysLocal(target.focus, 'path', 'offset')
        ) {
          surfaceEntry.scrollIntoView({
            anchor: Number(target.anchor.offset),
            focus: Number(target.focus.offset),
          });
        } else if (hasKeysLocal(target, 'path', 'offset')) {
          const off = Number(target.offset);
          surfaceEntry.scrollIntoView({ anchor: off, focus: off });
        } else {
          surfaceEntry.scrollIntoView(target);
        }
        return true;
      }
    }
  }
  if (!shouldScroll) return didReveal;
  if (
    !scrollOpts &&
    isVirtualized &&
    targetPath &&
    typeof targetPath[0] === 'number'
  ) {
    return true;
  }
  scrollTarget(target, domEl ?? editable);
  return true;
}

/** Measures the current caret viewport rect for scroll-into-view and bidi positioning. */
export function getCaretViewportRect(editable: HTMLElement): DOMRect | null {
  const range = readEditableDOMSelectionRange(editable, 0);
  if (!range) return null;
  if (!editable.contains(range.startContainer)) return null;
  const rects = range.getClientRects?.();
  if (rects && rects.length > 0) {
    const first = rects[0];
    if (first.height > 0 || first.width > 0) return first;
  }
  const rect = range.getBoundingClientRect?.();
  if (rect && (rect.height > 0 || rect.width > 0)) return rect;
  const fallbackEl =
    range.startContainer.nodeType === 1
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  return fallbackEl?.getBoundingClientRect?.() ?? null;
}

const scrollContainerCache = new WeakMap<
  HTMLElement,
  {
    readonly container: HTMLElement | null;
    readonly parent: HTMLElement | null;
  }
>();

function findNearestScrollableContainer(
  editable: HTMLElement
): HTMLElement | null {
  const cached = scrollContainerCache.get(editable);
  if (
    cached &&
    cached.parent === editable.parentElement &&
    (cached.container === null || cached.container.isConnected)
  ) {
    return cached.container;
  }
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  let cur: HTMLElement | null = editable;
  let found: HTMLElement | null = null;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    const ov = win?.getComputedStyle?.(cur)?.overflowY;
    if (
      (ov === 'auto' || ov === 'scroll' || ov === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 1
    ) {
      found = cur;
      break;
    }
    cur = cur.parentElement;
  }
  if (editable.isConnected) {
    scrollContainerCache.set(editable, {
      container: found,
      parent: editable.parentElement,
    });
  }
  return found;
}

/** Scrolls `scrollContainer` minimally so the active caret stays visible with `marginPx` padding. */
export function ensureSelectionVisible(
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 24
): void {
  const caretRect = getCaretViewportRect(editable);
  if (!caretRect) return;
  const container = scrollContainer ?? findNearestScrollableContainer(editable);
  if (container) {
    const box = container.getBoundingClientRect?.();
    if (!box || box.height <= 0) return;
    const effectiveMargin = Math.max(
      0,
      Math.min(marginPx, Math.max(0, (box.height - caretRect.height) / 2))
    );
    if (caretRect.top < box.top + effectiveMargin) {
      container.scrollTop -= box.top + effectiveMargin - caretRect.top;
    } else if (caretRect.bottom > box.bottom - effectiveMargin) {
      container.scrollTop += caretRect.bottom - (box.bottom - effectiveMargin);
    }
    return;
  }
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const scrollingEl = doc.scrollingElement as HTMLElement | null;
  if (
    win &&
    win.innerHeight > 0 &&
    scrollingEl &&
    scrollingEl.scrollHeight > win.innerHeight + 1
  ) {
    const effectiveMargin = Math.max(
      0,
      Math.min(marginPx, Math.max(0, (win.innerHeight - caretRect.height) / 2))
    );
    if (caretRect.top < effectiveMargin) {
      win.scrollBy(0, caretRect.top - effectiveMargin);
    } else if (caretRect.bottom > win.innerHeight - effectiveMargin) {
      win.scrollBy(0, caretRect.bottom - (win.innerHeight - effectiveMargin));
    }
    return;
  }
  const fallback = editable.parentElement;
  if (!fallback) return;
  const box = fallback.getBoundingClientRect?.();
  if (!box || box.height <= 0) return;
  const effectiveMargin = Math.max(
    0,
    Math.min(marginPx, Math.max(0, (box.height - caretRect.height) / 2))
  );
  if (caretRect.top < box.top + effectiveMargin) {
    fallback.scrollTop -= box.top + effectiveMargin - caretRect.top;
  } else if (caretRect.bottom > box.bottom - effectiveMargin) {
    fallback.scrollTop += caretRect.bottom - (box.bottom - effectiveMargin);
  }
}

export function scrollCaretIntoVisualViewportHelper(
  editable: HTMLElement,
  scrollContainer?: HTMLElement | null,
  marginPx = 16
): void {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  if (!win) return;
  const caretRect = getCaretViewportRect(editable);
  if (!caretRect) return;
  const vv = win.visualViewport;
  const vvTop = vv ? vv.offsetTop : 0;
  const vvHeight = vv ? vv.height : win.innerHeight;
  if (vvHeight <= 0) return;
  const vvBottom = vvTop + vvHeight;
  const effMargin = Math.min(
    marginPx,
    Math.max(0, (vvHeight - caretRect.height) / 2)
  );
  let remaining = 0;
  if (caretRect.bottom > vvBottom - effMargin) {
    remaining = caretRect.bottom - (vvBottom - effMargin);
  } else if (caretRect.top < vvTop + effMargin) {
    remaining = caretRect.top - (vvTop + effMargin);
  }
  if (Math.abs(remaining) < 1) return;

  const scrollIfScrollable = (el: HTMLElement): void => {
    if (el.scrollHeight <= el.clientHeight + 1) return;
    const ov =
      typeof win.getComputedStyle === 'function'
        ? win.getComputedStyle(el).overflowY
        : '';
    if (ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay') return;
    const before = el.scrollTop;
    el.scrollTop = before + remaining;
    remaining -= el.scrollTop - before;
  };

  let cur: HTMLElement | null =
    scrollContainer && scrollContainer !== editable
      ? scrollContainer
      : editable.parentElement;
  while (
    cur &&
    cur !== doc.body &&
    cur !== doc.documentElement &&
    Math.abs(remaining) >= 1
  ) {
    scrollIfScrollable(cur);
    cur = cur.parentElement;
  }
  if (Math.abs(remaining) >= 1) scrollIfScrollable(editable);
  if (Math.abs(remaining) >= 1 && typeof win.scrollBy === 'function') {
    win.scrollBy(0, remaining);
  }
}
