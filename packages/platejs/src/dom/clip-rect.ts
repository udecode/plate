/** Frozen viewport rectangle shared across DOM and React geometry owners. */
export interface ViewportRect {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

export type ViewportBoxLike = Readonly<
  Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>
>;

const CLIPPING_OVERFLOW_PATTERN = /^(auto|clip|hidden|overlay|scroll)$/;
const POSITIONED_PATTERN = /^(absolute|fixed|relative|sticky)$/;
const CONTAINING_CONTAIN_PATTERN = /\b(content|layout|paint|strict)\b/;
const CONTAINING_WILL_CHANGE_PATTERN = /\b(filter|perspective|transform)\b/;

export function createViewportRect(
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect {
  return Object.freeze({
    bottom,
    height: Math.max(0, bottom - top),
    left,
    right,
    top,
    width: Math.max(0, right - left),
    x: left,
    y: top,
  });
}

export function toViewportRect(rect: ViewportBoxLike): ViewportRect {
  return createViewportRect(rect.left, rect.top, rect.right, rect.bottom);
}

export function cutViewportRect(
  rect: ViewportBoxLike,
  clip: ViewportRect
): ViewportRect | null {
  if (clip.bottom <= clip.top || clip.right <= clip.left) return null;
  const outsideY =
    rect.top === rect.bottom
      ? rect.top < clip.top || rect.top > clip.bottom
      : rect.bottom <= clip.top || rect.top >= clip.bottom;
  const outsideX =
    rect.left === rect.right
      ? rect.left < clip.left || rect.left > clip.right
      : rect.right <= clip.left || rect.left >= clip.right;
  if (outsideY || outsideX) return null;
  return createViewportRect(
    Math.max(rect.left, clip.left),
    Math.max(rect.top, clip.top),
    Math.min(rect.right, clip.right),
    Math.min(rect.bottom, clip.bottom)
  );
}

export function getFlatTreeParentElement(element: Element): Element | null {
  return (
    element.assignedSlot ??
    element.parentElement ??
    (element.getRootNode() as ShadowRoot).host ??
    null
  );
}

const isCssValueSet = (value: string | undefined): boolean =>
  Boolean(value && value !== 'none');

export function isCssContainingBlock(
  style: CSSStyleDeclaration | null | undefined
): boolean {
  if (!style) return false;
  return (
    isCssValueSet(style.transform) ||
    isCssValueSet(style.perspective) ||
    isCssValueSet(style.filter) ||
    isCssValueSet(style.getPropertyValue?.('backdrop-filter')) ||
    CONTAINING_CONTAIN_PATTERN.test(style.contain ?? '') ||
    CONTAINING_WILL_CHANGE_PATTERN.test(style.willChange ?? '')
  );
}

export function clipsCssAxes(
  style: CSSStyleDeclaration | null | undefined,
  fallbackElement?: Partial<HTMLElement> | null
): Readonly<{ x: boolean; y: boolean }> {
  if (style && (style.display === 'contents' || style.display === 'inline')) {
    return { x: false, y: false };
  }
  const fs = fallbackElement?.style;
  const fb = style?.overflow || fs?.overflow || '';
  return {
    x: CLIPPING_OVERFLOW_PATTERN.test(style?.overflowX || fs?.overflowX || fb),
    y: CLIPPING_OVERFLOW_PATTERN.test(style?.overflowY || fs?.overflowY || fb),
  };
}

export function walkClipChain(
  element: Element,
  includeSelf: boolean,
  checkHidden: boolean,
  checkVisibilityHidden: boolean
): Array<readonly [Element, boolean, boolean]> | null {
  const doc = element.ownerDocument;
  const win = doc?.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') return null;

  const boxes: Array<readonly [Element, boolean, boolean]> = [];
  const ownStyle = win.getComputedStyle(element);
  if (
    checkHidden &&
    (ownStyle.display === 'none' ||
      (checkVisibilityHidden && ownStyle.visibility === 'hidden'))
  ) {
    return null;
  }
  let { position } = ownStyle;
  if (includeSelf) {
    const own = clipsCssAxes(ownStyle, element);
    if (own.x || own.y) boxes.push([element, own.x, own.y]);
  }

  let parent = getFlatTreeParentElement(element);
  while (parent && parent !== doc.body && parent !== doc.documentElement) {
    const style = win.getComputedStyle(parent);
    if (
      checkHidden &&
      (style.display === 'none' ||
        (checkVisibilityHidden && style.visibility === 'hidden'))
    ) {
      return null;
    }
    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' &&
          !POSITIONED_PATTERN.test(style.position))) &&
      !isCssContainingBlock(style);
    if (!escapes) {
      const axes = clipsCssAxes(style, parent);
      if (axes.x || axes.y) boxes.push([parent, axes.x, axes.y]);
      ({ position } = style);
    }
    parent = getFlatTreeParentElement(parent);
  }
  return boxes;
}

export function intersectClipBoxes(
  boxes: ReadonlyArray<readonly [Element, boolean, boolean]>,
  left: number,
  top: number,
  right: number,
  bottom: number,
  readRect?: (el: Element) => DOMRectReadOnly
): ViewportRect | null {
  let l = left;
  let t = top;
  let r = right;
  let b = bottom;
  for (const [el, clipX, clipY] of boxes) {
    const clip = readRect ? readRect(el) : el.getBoundingClientRect();
    const { offsetHeight, offsetWidth } = el as Partial<HTMLElement>;
    if (!clip.width && !clip.height && !el.clientWidth && !el.clientHeight) {
      continue;
    }
    const sx = offsetWidth ? clip.width / offsetWidth : 1;
    const sy = offsetHeight ? clip.height / offsetHeight : 1;
    if (clipX) {
      const cl = clip.left + el.clientLeft * sx;
      l = Math.max(l, cl);
      r = Math.min(
        r,
        cl + (el.clientWidth || offsetWidth ? el.clientWidth * sx : clip.width)
      );
    }
    if (clipY) {
      const ct = clip.top + el.clientTop * sy;
      t = Math.max(t, ct);
      b = Math.min(
        b,
        ct +
          (el.clientHeight || offsetHeight ? el.clientHeight * sy : clip.height)
      );
    }
  }
  return r > l && b > t ? createViewportRect(l, t, r, b) : null;
}

export function readOverlayClipRect(
  editable: HTMLElement
): ViewportRect | null {
  const doc = editable.ownerDocument;
  const win = doc?.defaultView;
  if (!win) return null;
  const boxes = walkClipChain(editable, true, true, false);
  if (!boxes) return null;
  const docEl = doc.documentElement;
  return intersectClipBoxes(
    boxes,
    0,
    0,
    docEl.clientWidth || win.innerWidth,
    docEl.clientHeight || win.innerHeight
  );
}

type ResizeListener = (entries: readonly ResizeObserverEntry[]) => void;
type SharedResizePool = {
  readonly listeners: Map<Element, Set<ResizeListener>>;
  readonly observer: ResizeObserver;
};

const sharedResizePools =
  /*#__PURE__*/
  new WeakMap<typeof ResizeObserver, SharedResizePool>();

export function observeElementResize(
  element: Element,
  listener: ResizeListener
): () => void {
  const ctor =
    element.ownerDocument?.defaultView?.ResizeObserver ??
    (typeof globalThis.ResizeObserver === 'function'
      ? globalThis.ResizeObserver
      : null);
  if (typeof ctor !== 'function') return () => {};
  let pool = sharedResizePools.get(ctor);
  if (!pool) {
    const listeners = new Map<Element, Set<ResizeListener>>();
    pool = {
      listeners,
      observer: new ctor((entries) => {
        const grouped = new Map<ResizeListener, ResizeObserverEntry[]>();
        for (const entry of entries) {
          for (const cb of listeners.get(entry.target) ?? []) {
            const list = grouped.get(cb);
            if (list) list.push(entry);
            else grouped.set(cb, [entry]);
          }
        }
        for (const [cb, list] of grouped) cb(list);
      }),
    };
    sharedResizePools.set(ctor, pool);
  }
  let set = pool.listeners.get(element);
  if (!set) {
    set = new Set();
    pool.listeners.set(element, set);
    pool.observer.observe(element);
  }
  set.add(listener);
  return () => {
    const cur = pool.listeners.get(element);
    if (!cur?.delete(listener) || cur.size > 0) return;
    pool.listeners.delete(element);
    pool.observer.unobserve(element);
    if (pool.listeners.size === 0 && sharedResizePools.get(ctor) === pool) {
      pool.observer.disconnect();
      sharedResizePools.delete(ctor);
    }
  };
}

export function observeElementResizeSet(
  targets: Iterable<Element | null | undefined>,
  listener: () => void
): () => void {
  const cleanups: Array<() => void> = [];
  for (const el of targets) {
    if (el) cleanups.push(observeElementResize(el, listener));
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
