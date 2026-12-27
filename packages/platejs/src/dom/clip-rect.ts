import type { Point } from '../core';
import { getOrInit } from '../core/plugin-utils';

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

export const createViewportRect = (
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect =>
  Object.freeze({
    bottom,
    height: Math.max(0, bottom - top),
    left,
    right,
    top,
    width: Math.max(0, right - left),
    x: left,
    y: top,
  });

export const toViewportRect = (r: ViewportBoxLike): ViewportRect =>
  createViewportRect(r.left, r.top, r.right, r.bottom);

export function cutViewportRect(
  rect: ViewportBoxLike,
  clip: ViewportRect
): ViewportRect | null {
  if (
    clip.bottom <= clip.top ||
    clip.right <= clip.left ||
    (rect.top === rect.bottom
      ? rect.top < clip.top || rect.top > clip.bottom
      : rect.bottom <= clip.top || rect.top >= clip.bottom) ||
    (rect.left === rect.right
      ? rect.left < clip.left || rect.left > clip.right
      : rect.right <= clip.left || rect.left >= clip.right)
  ) {
    return null;
  }
  return createViewportRect(
    Math.max(rect.left, clip.left),
    Math.max(rect.top, clip.top),
    Math.min(rect.right, clip.right),
    Math.min(rect.bottom, clip.bottom)
  );
}

export const getFlatTreeParentElement = (element: Element): Element | null =>
  element.assignedSlot ??
  element.parentElement ??
  (element.getRootNode() as ShadowRoot).host ??
  null;

const isCssSet = (v: string | undefined) => Boolean(v && v !== 'none');

export const isCssContainingBlock = (
  style: CSSStyleDeclaration | null | undefined
): boolean =>
  Boolean(
    style &&
    (isCssSet(style.transform) ||
      isCssSet(style.perspective) ||
      isCssSet(style.filter) ||
      isCssSet(style.getPropertyValue?.('backdrop-filter')) ||
      CONTAINING_CONTAIN_PATTERN.test(style.contain ?? '') ||
      CONTAINING_WILL_CHANGE_PATTERN.test(style.willChange ?? ''))
  );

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
  checkVis: boolean
): Array<readonly [Element, boolean, boolean]> | null {
  const doc = element.ownerDocument;
  const win = doc?.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') return null;
  const isHid = (s: CSSStyleDeclaration) =>
    checkHidden &&
    (s.display === 'none' || (checkVis && s.visibility === 'hidden'));
  const boxes: Array<readonly [Element, boolean, boolean]> = [];
  const ownStyle = win.getComputedStyle(element);
  if (isHid(ownStyle)) return null;
  let { position } = ownStyle;
  if (includeSelf) {
    const own = clipsCssAxes(ownStyle, element);
    if (own.x || own.y) boxes.push([element, own.x, own.y]);
  }
  for (
    let parent = getFlatTreeParentElement(element);
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = getFlatTreeParentElement(parent)
  ) {
    const style = win.getComputedStyle(parent);
    if (isHid(style)) return null;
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
  let [l, t, r, b] = [left, top, right, bottom];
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
  const pool = getOrInit(sharedResizePools, ctor, () => {
    const listeners = new Map<Element, Set<ResizeListener>>();
    return {
      listeners,
      observer: new ctor((entries) => {
        const grouped = new Map<ResizeListener, ResizeObserverEntry[]>();
        for (const entry of entries) {
          for (const cb of listeners.get(entry.target) ?? []) {
            getOrInit(grouped, cb, () => []).push(entry);
          }
        }
        for (const [cb, list] of grouped) cb(list);
      }),
    };
  });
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
    if (!pool.listeners.size && sharedResizePools.get(ctor) === pool) {
      pool.observer.disconnect();
      sharedResizePools.delete(ctor);
    }
  };
}

export function observeElementResizeSet(
  targets: Iterable<Element | null | undefined>,
  listener: () => void
): () => void {
  const cleanups = [...targets]
    .filter((el): el is Element => Boolean(el))
    .map((el) => observeElementResize(el, listener));
  return () => cleanups.forEach((fn) => fn());
}

/** Paints and clips a collapsed inactive-selection caret inside scrolling ancestors. */
export function createInactiveCaretOverlay(
  editable: HTMLElement,
  resolveDomPoint: (pt: Point) => readonly [Node, number] | null
): {
  readonly clear: () => void;
  readonly sync: (anchor: Point | null) => void;
} {
  const doc = editable.ownerDocument;
  let caretEl: HTMLSpanElement | null = null;
  let ac: AbortController | null = null;
  let stopResize: (() => void) | null = null;
  let resizeTargets: Element[] = [];
  let lastAnchor: Point | null = null;

  const removeEl = () => {
    caretEl?.remove();
    caretEl = null;
  };
  const clear = () => {
    lastAnchor = null;
    ac?.abort();
    ac = null;
    stopResize?.();
    stopResize = null;
    resizeTargets = [];
    removeEl();
  };
  const sync = (anchor: Point | null) => {
    lastAnchor = anchor;
    if (!anchor) {
      clear();
      return;
    }
    const win = doc.defaultView;
    if (!win || !editable.isConnected) {
      removeEl();
      return;
    }
    if (!ac) {
      ac = new AbortController();
      const sig = { capture: true, passive: true, signal: ac.signal };
      const redraw = () => sync(lastAnchor);
      win.addEventListener('scroll', redraw, sig);
      win.addEventListener('resize', redraw, sig);
    }
    const boxes = walkClipChain(editable, true, true, true);
    const nextTargets = boxes ? [editable, ...boxes.map(([el]) => el)] : [];
    if (
      nextTargets.length !== resizeTargets.length ||
      nextTargets.some((el, i) => el !== resizeTargets[i])
    ) {
      stopResize?.();
      stopResize = nextTargets.length
        ? observeElementResizeSet(nextTargets, () => sync(lastAnchor))
        : null;
      resizeTargets = nextTargets;
    }
    const vw = doc.documentElement.clientWidth || win.innerWidth;
    const vh = doc.documentElement.clientHeight || win.innerHeight;
    const clip = boxes ? intersectClipBoxes(boxes, 0, 0, vw, vh) : null;
    const domPt = clip ? resolveDomPoint(anchor) : null;
    if (!clip || !domPt) {
      removeEl();
      return;
    }
    const rg = doc.createRange();
    try {
      rg.setStart(domPt[0], domPt[1]);
      rg.collapse(true);
    } catch {
      removeEl();
      return;
    }
    const raw =
      Array.from(rg.getClientRects()).find(
        (x) => x.height > 0 || x.width > 0
      ) ?? rg.getBoundingClientRect();
    let box: ViewportRect;
    if (raw.height > 0 || raw.width > 0) {
      box = toViewportRect(raw);
    } else {
      const hr = (
        (domPt[0].nodeType === 1
          ? domPt[0]
          : domPt[0].parentElement) as Element | null
      )?.getBoundingClientRect();
      if (!hr || hr.height <= 0) {
        removeEl();
        return;
      }
      box = createViewportRect(hr.left, hr.top, hr.left, hr.bottom);
    }
    if (!cutViewportRect(box, clip)) {
      removeEl();
      return;
    }
    if (!caretEl?.isConnected) {
      caretEl = doc.createElement('span');
      caretEl.setAttribute('aria-hidden', 'true');
      caretEl.setAttribute('contenteditable', 'false');
      caretEl.setAttribute('data-editor-decoration', 'true');
      caretEl.setAttribute('data-editor-inactive-selection-caret', '');
      caretEl.setAttribute('data-editor-root-chrome-ignore', 'true');
      caretEl.setAttribute('data-foreign-surface', 'foreign-widget');
      editable.appendChild(caretEl);
    }
    caretEl.style.cssText = `position:fixed;pointer-events:none;left:${box.left}px;top:${box.top}px;height:${Math.max(box.height, 1)}px;clip-path:inset(${clip.top - box.top}px calc(100% - ${clip.right - box.left}px) calc(100% - ${clip.bottom - box.top}px) ${clip.left - box.left}px)`;
  };
  return { clear, sync };
}
