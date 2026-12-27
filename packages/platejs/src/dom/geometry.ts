import { getOrInit } from '../core/plugin-utils';
import {
  createViewportRect,
  cutViewportRect,
  getFlatTreeParentElement,
  intersectClipBoxes,
  observeElementResizeSet,
  toViewportRect,
  type ViewportBoxLike,
  type ViewportRect,
  walkClipChain,
} from './clip-rect';
import { subscribeEditableDomMutations } from './observer';

export {
  clipsCssAxes,
  createViewportRect,
  cutViewportRect,
  getFlatTreeParentElement,
  isCssContainingBlock,
  toViewportRect,
  type ViewportBoxLike,
  type ViewportRect,
} from './clip-rect';

export type ElementClipResult =
  | Readonly<{ kind: 'unbounded' }>
  | Readonly<{ clipRect: ViewportRect | null; kind: 'bounded' }>;

export interface GeometryFrameReadCache {
  readonly boundingRects: Map<Element, DOMRectReadOnly>;
  readonly clipResults: Map<
    Element,
    Readonly<{ flags: number; result: ElementClipResult }>
  >;
  readonly containerFrames: Map<Element, unknown>;
}

export interface ReadElementClipOptions {
  readonly cache?: GeometryFrameReadCache | null;
  readonly checkHidden?: boolean;
  readonly checkVisibilityHidden?: boolean;
  readonly fallbackToElementRectOnZeroViewport?: boolean;
  readonly includeSelf?: boolean;
}

export interface BindGeometryDOMObserversOptions {
  readonly container?: HTMLElement | null;
  readonly editable?: HTMLElement | null;
  readonly extraTargets?: Iterable<Element | null | undefined>;
  readonly fallbackDocument?: Document | null;
  readonly includeMutations?: boolean;
  readonly includeSelection?: boolean;
  readonly onChange: () => void;
  readonly onSelectionChange?: () => void;
}

const NOOP = () => {};
let activeFrameReadCache: GeometryFrameReadCache | null = null;

export const getActiveGeometryFrameReadCache =
  (): GeometryFrameReadCache | null => activeFrameReadCache;

export function withGeometryFrameReadCache<T>(
  fn: (cache: GeometryFrameReadCache) => T,
  existing?: GeometryFrameReadCache | null
): T {
  const prev = activeFrameReadCache;
  const cache = existing ??
    prev ?? {
      boundingRects: new Map(),
      clipResults: new Map(),
      containerFrames: new Map(),
    };
  activeFrameReadCache = cache;
  try {
    return fn(cache);
  } finally {
    activeFrameReadCache = prev;
  }
}

export const readElementBoundingRect = (
  element: Element,
  cache?: GeometryFrameReadCache | null
): DOMRectReadOnly => {
  const resolved = cache ?? activeFrameReadCache;
  return resolved
    ? getOrInit(resolved.boundingRects, element, () =>
        element.getBoundingClientRect()
      )
    : element.getBoundingClientRect();
};

export function cutViewportRects(
  rects: Iterable<ViewportBoxLike>,
  clip: ViewportRect
): readonly ViewportRect[] {
  const visible: ViewportRect[] = [];
  for (const rect of rects) {
    const cut = cutViewportRect(rect, clip);
    if (cut) visible.push(cut);
  }
  return visible;
}

export function unionViewportRects(
  rects: readonly ViewportRect[]
): ViewportRect | null {
  if (!rects.length) return null;
  let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const x of rects) {
    l = Math.min(l, x.left);
    t = Math.min(t, x.top);
    r = Math.max(r, x.right);
    b = Math.max(b, x.bottom);
  }
  return createViewportRect(l, t, r, b);
}

/** Projects a viewport rectangle into coordinates relative to a container element. */
export function projectViewportRectToContainer(
  rect: ViewportBoxLike & {
    readonly height: number;
    readonly width: number;
    readonly x?: number;
    readonly y?: number;
  },
  container: {
    readonly left: number;
    readonly paddingOriginLeft?: number;
    readonly paddingOriginTop?: number;
    readonly scaleX?: number;
    readonly scaleY?: number;
    readonly top: number;
  }
): ViewportRect {
  const sx = container.scaleX && container.scaleX > 0 ? container.scaleX : 1;
  const sy = container.scaleY && container.scaleY > 0 ? container.scaleY : 1;
  const left =
    (rect.left - (container.paddingOriginLeft ?? container.left)) / sx;
  const top = (rect.top - (container.paddingOriginTop ?? container.top)) / sy;
  return createViewportRect(
    left,
    top,
    left + rect.width / sx,
    top + rect.height / sy
  );
}

export const viewportRectEqual = (
  a: ViewportRect | null,
  b: ViewportRect | null
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom &&
    a.width === b.width &&
    a.height === b.height);

export const viewportRectListEqual = (
  a: readonly ViewportRect[],
  b: readonly ViewportRect[]
): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((r, i) => viewportRectEqual(r ?? null, b[i] ?? null)));

export function getOwnerWindow(
  node?: Node | null
): (Window & typeof globalThis) | null {
  const doc = node
    ? node.nodeType === 9
      ? (node as Document)
      : node.ownerDocument
    : null;
  return doc?.defaultView ?? (typeof window === 'undefined' ? null : window);
}

export function isHTMLElementNode(
  node: unknown,
  view?: (Window & typeof globalThis) | null
): node is HTMLElement {
  if (!node || typeof node !== 'object' || (node as Node).nodeType !== 1) {
    return false;
  }
  const Ctor = (view ?? (node as Node).ownerDocument?.defaultView ?? null)
    ?.HTMLElement;
  return typeof Ctor === 'function'
    ? node instanceof Ctor
    : typeof HTMLElement === 'undefined' || node instanceof HTMLElement;
}

function collectFlatTreeShadowRoots(
  elements: Iterable<Element | null | undefined>
): Set<ShadowRoot> {
  const out = new Set<ShadowRoot>();
  for (const start of elements) {
    for (
      let cur: Element | null = start ?? null;
      cur;
      cur = getFlatTreeParentElement(cur)
    ) {
      const rn = cur.getRootNode();
      if (rn?.nodeType === 11 && 'host' in rn) out.add(rn as ShadowRoot);
    }
  }
  return out;
}

export function readElementClipResult(
  element: HTMLElement | null | undefined,
  options?: ReadElementClipOptions
): ElementClipResult {
  if (!element) return { kind: 'unbounded' };
  const cache = options?.cache ?? activeFrameReadCache;
  const includeSelf = options?.includeSelf !== false;
  const checkHidden = options?.checkHidden !== false;
  const checkVis = checkHidden && options?.checkVisibilityHidden !== false;
  const fallbackEl = Boolean(options?.fallbackToElementRectOnZeroViewport);
  const flags =
    Number(includeSelf) |
    (Number(checkHidden) << 1) |
    (Number(checkVis) << 2) |
    (Number(fallbackEl) << 3);
  const cached = cache?.clipResults.get(element);
  if (cached?.flags === flags) return cached.result;

  const doc = element.ownerDocument;
  const win = doc?.defaultView;
  let result: ElementClipResult;
  if (!win || typeof win.getComputedStyle !== 'function') {
    result = fallbackEl
      ? {
          clipRect: toViewportRect(readElementBoundingRect(element, cache)),
          kind: 'bounded',
        }
      : { kind: 'unbounded' };
  } else {
    const boxes = walkClipChain(element, includeSelf, checkHidden, checkVis);
    if (!boxes) {
      result = { clipRect: null, kind: 'bounded' };
    } else {
      const docEl = doc.documentElement;
      const rawW = docEl?.clientWidth ?? 0;
      const rawH = docEl?.clientHeight ?? 0;
      const unmockedZero =
        !rawW &&
        !rawH &&
        (!docEl ||
          (!Object.hasOwn(docEl, 'clientWidth') &&
            !Object.hasOwn(docEl, 'clientHeight')));
      const vw = unmockedZero ? win.innerWidth : rawW;
      const vh = unmockedZero ? win.innerHeight : rawH;
      if (!fallbackEl && unmockedZero && !boxes.length && !vw && !vh) {
        result = { kind: 'unbounded' };
      } else {
        const elRect =
          fallbackEl && (vw <= 0 || vh <= 0)
            ? readElementBoundingRect(element, cache)
            : null;
        result = {
          clipRect: intersectClipBoxes(
            boxes,
            vw > 0 ? 0 : (elRect?.left ?? 0),
            vh > 0 ? 0 : (elRect?.top ?? 0),
            vw > 0 ? vw : (elRect?.right ?? 0),
            vh > 0 ? vh : (elRect?.bottom ?? 0),
            (el) => readElementBoundingRect(el, cache)
          ),
          kind: 'bounded',
        };
      }
    }
  }
  cache?.clipResults.set(element, { flags, result });
  return result;
}

export const readElementClipRect = (
  element: HTMLElement | null | undefined,
  options?: ReadElementClipOptions
): ViewportRect | null => {
  const result = readElementClipResult(element, options);
  return result.kind === 'bounded' ? result.clipRect : null;
};

type SharedWindowRafQueue = {
  readonly callbacks: Set<() => void>;
  rafId: number | null;
};
const sharedWindowRafQueues =
  /*#__PURE__*/
  new WeakMap<Window, SharedWindowRafQueue>();

export function scheduleOwnerWindowRaf(
  win: Window | null | undefined,
  cb: () => void
): () => void {
  if (!win || typeof win.requestAnimationFrame !== 'function') {
    withGeometryFrameReadCache(() => cb());
    return NOOP;
  }
  const queue = getOrInit(sharedWindowRafQueues, win, () => ({
    callbacks: new Set<() => void>(),
    rafId: null,
  }));
  queue.callbacks.add(cb);
  if (queue.rafId === null) {
    queue.rafId = win.requestAnimationFrame(() => {
      queue.rafId = null;
      const batch = [...queue.callbacks];
      queue.callbacks.clear();
      withGeometryFrameReadCache(() => batch.forEach((fn) => fn()));
    });
  }
  return () => cancelOwnerWindowRaf(win, cb);
}

export function cancelOwnerWindowRaf(
  win: Window | null | undefined,
  cb: () => void
): void {
  const queue = win && sharedWindowRafQueues.get(win);
  if (!queue) return;
  queue.callbacks.delete(cb);
  if (!queue.callbacks.size && queue.rafId !== null) {
    win.cancelAnimationFrame?.(queue.rafId);
    queue.rafId = null;
  }
}

export function bindGeometryDOMObservers({
  container = null,
  editable = null,
  extraTargets,
  fallbackDocument = null,
  includeMutations = false,
  includeSelection = false,
  onChange,
  onSelectionChange,
}: BindGeometryDOMObserversOptions): () => void {
  const extraList = extraTargets
    ? ([...extraTargets].filter(Boolean) as Element[])
    : [];
  const seed = editable ?? container ?? extraList[0] ?? null;
  let disposed = false;
  const cleanups: Array<() => void> = [];
  const listen = (
    target:
      | {
          addEventListener?: (...a: any[]) => void;
          removeEventListener?: (...a: any[]) => void;
        }
      | null
      | undefined,
    type: string,
    fn: () => void,
    opts?: AddEventListenerOptions | boolean
  ) => {
    if (!target?.addEventListener) return;
    target.addEventListener(type, fn, opts);
    cleanups.push(() =>
      target.removeEventListener?.(
        type,
        fn,
        typeof opts === 'boolean' ? opts : opts?.capture
      )
    );
  };
  const notify = () => {
    if (!disposed) onChange();
  };
  const notifySel = () => {
    if (!disposed) (onSelectionChange ?? onChange)();
  };
  const disposeAll = () => {
    if (disposed) return;
    disposed = true;
    for (const fn of cleanups) fn();
    cleanups.length = 0;
  };
  if (!seed) {
    if (!includeSelection || !fallbackDocument) return NOOP;
    listen(fallbackDocument, 'selectionchange', notifySel);
    return disposeAll;
  }
  const doc = seed.ownerDocument;
  const win = doc?.defaultView ?? null;
  if (!doc) return NOOP;

  const resizeTargets = new Set<Element>();
  for (const start of [editable, container, ...extraList]) {
    for (
      let cur: Element | null = start;
      cur;
      cur = getFlatTreeParentElement(cur)
    ) {
      resizeTargets.add(cur);
      if (cur === doc.documentElement) break;
    }
  }
  if (resizeTargets.size) {
    cleanups.push(observeElementResizeSet(resizeTargets, notify));
  }
  if (includeMutations) {
    if (editable) {
      cleanups.push(subscribeEditableDomMutations(editable, notify));
    }
    if (win?.MutationObserver) {
      const seen = new Set<Element>();
      for (
        let anc: Element | null = container ?? editable, depth = 0;
        anc && anc !== doc.body && anc !== doc.documentElement && depth < 16;
        anc = getFlatTreeParentElement(anc), depth += 1
      ) {
        if (anc !== editable && !seen.has(anc)) seen.add(anc);
      }
      if (seen.size) {
        const mo = new win.MutationObserver(notify);
        for (const anc of seen) {
          mo.observe(anc, {
            attributeFilter: ['class', 'style'],
            attributes: true,
          });
        }
        cleanups.push(() => mo.disconnect());
      }
    }
  }

  listen(doc, 'scroll', notify, { capture: true, passive: true });
  listen(doc, 'load', notify, true);
  if (includeSelection) listen(doc, 'selectionchange', notifySel);
  listen(win, 'resize', notify, { passive: true });
  listen(win?.visualViewport, 'resize', notify, { passive: true });
  listen(win?.visualViewport, 'scroll', notify, { passive: true });
  for (const sr of collectFlatTreeShadowRoots([
    editable,
    container,
    ...extraList,
  ])) {
    listen(sr, 'scroll', notify, { capture: true, passive: true });
  }
  listen(doc.fonts, 'loadingdone', notify);
  return disposeAll;
}
