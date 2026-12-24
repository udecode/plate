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

function createGeometryFrameReadCache(): GeometryFrameReadCache {
  return {
    boundingRects: new Map(),
    clipResults: new Map(),
    containerFrames: new Map(),
  };
}

export function getActiveGeometryFrameReadCache(): GeometryFrameReadCache | null {
  return activeFrameReadCache;
}

export function withGeometryFrameReadCache<T>(
  fn: (cache: GeometryFrameReadCache) => T,
  existing?: GeometryFrameReadCache | null
): T {
  const prev = activeFrameReadCache;
  const cache = existing ?? prev ?? createGeometryFrameReadCache();
  activeFrameReadCache = cache;
  try {
    return fn(cache);
  } finally {
    activeFrameReadCache = prev;
  }
}

export function readElementBoundingRect(
  element: Element,
  cache?: GeometryFrameReadCache | null
): DOMRectReadOnly {
  const resolved = cache ?? activeFrameReadCache;
  if (!resolved) return element.getBoundingClientRect();
  let rect = resolved.boundingRects.get(element);
  if (!rect) {
    rect = element.getBoundingClientRect();
    resolved.boundingRects.set(element, rect);
  }
  return rect;
}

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
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rects) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return createViewportRect(left, top, right, bottom);
}

/** Projects a viewport rectangle into coordinates relative to a container element. */
export function projectViewportRectToContainer(
  rect: {
    readonly bottom: number;
    readonly height: number;
    readonly left: number;
    readonly right: number;
    readonly top: number;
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
  const originLeft = container.paddingOriginLeft ?? container.left;
  const originTop = container.paddingOriginTop ?? container.top;
  const sx = container.scaleX && container.scaleX > 0 ? container.scaleX : 1;
  const sy = container.scaleY && container.scaleY > 0 ? container.scaleY : 1;
  const left = (rect.left - originLeft) / sx;
  const top = (rect.top - originTop) / sy;
  return createViewportRect(
    left,
    top,
    left + rect.width / sx,
    top + rect.height / sy
  );
}

export function viewportRectEqual(
  a: ViewportRect | null,
  b: ViewportRect | null
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.left === b.left &&
      a.top === b.top &&
      a.right === b.right &&
      a.bottom === b.bottom &&
      a.width === b.width &&
      a.height === b.height)
  );
}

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
  if (node) {
    const doc = node.nodeType === 9 ? (node as Document) : node.ownerDocument;
    if (doc?.defaultView) return doc.defaultView;
  }
  return typeof window === 'undefined' ? null : window;
}

export function isHTMLElementNode(
  node: unknown,
  view?: (Window & typeof globalThis) | null
): node is HTMLElement {
  if (!node || typeof node !== 'object') return false;
  const candidate = node as Node;
  if (candidate.nodeType !== 1) return false;
  const HtmlElementCtor = (view ?? candidate.ownerDocument?.defaultView ?? null)
    ?.HTMLElement;
  if (typeof HtmlElementCtor === 'function') {
    return candidate instanceof HtmlElementCtor;
  }
  return typeof HTMLElement === 'undefined'
    ? true
    : candidate instanceof HTMLElement;
}

function collectFlatTreeShadowRoots(
  elements: Iterable<Element | null | undefined>
): Set<ShadowRoot> {
  const shadowRoots = new Set<ShadowRoot>();
  for (const start of elements) {
    let cur: Element | null = start ?? null;
    while (cur) {
      const rootNode = cur.getRootNode();
      if (rootNode && rootNode.nodeType === 11 && 'host' in rootNode) {
        shadowRoots.add(rootNode as ShadowRoot);
      }
      cur = getFlatTreeParentElement(cur);
    }
  }
  return shadowRoots;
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
    (includeSelf ? 1 : 0) |
    (checkHidden ? 2 : 0) |
    (checkVis ? 4 : 0) |
    (fallbackEl ? 8 : 0);

  const cached = cache?.clipResults.get(element);
  if (cached && cached.flags === flags) return cached.result;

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
        rawW === 0 &&
        rawH === 0 &&
        (!docEl ||
          (!Object.hasOwn(docEl, 'clientWidth') &&
            !Object.hasOwn(docEl, 'clientHeight')));
      const vw = unmockedZero ? win.innerWidth : rawW;
      const vh = unmockedZero ? win.innerHeight : rawH;

      if (!fallbackEl && unmockedZero && boxes.length === 0 && !vw && !vh) {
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

export function readElementClipRect(
  element: HTMLElement | null | undefined,
  options?: ReadElementClipOptions
): ViewportRect | null {
  const result = readElementClipResult(element, options);
  return result.kind === 'bounded' ? result.clipRect : null;
}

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
  let queue = sharedWindowRafQueues.get(win);
  if (!queue) {
    queue = { callbacks: new Set(), rafId: null };
    sharedWindowRafQueues.set(win, queue);
  }
  queue.callbacks.add(cb);
  if (queue.rafId === null) {
    const activeQueue = queue;
    activeQueue.rafId = win.requestAnimationFrame(() => {
      activeQueue.rafId = null;
      const batch = [...activeQueue.callbacks];
      activeQueue.callbacks.clear();
      withGeometryFrameReadCache(() => {
        for (const fn of batch) fn();
      });
    });
  }
  return () => cancelOwnerWindowRaf(win, cb);
}

export function cancelOwnerWindowRaf(
  win: Window | null | undefined,
  cb: () => void
): void {
  if (!win) return;
  const queue = sharedWindowRafQueues.get(win);
  if (!queue) return;
  queue.callbacks.delete(cb);
  if (queue.callbacks.size === 0 && queue.rafId !== null) {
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
  const notifySelection = () => {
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
    listen(fallbackDocument, 'selectionchange', notifySelection);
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

  if (includeMutations && win?.MutationObserver) {
    const mo = new win.MutationObserver(notify);
    if (editable) {
      mo.observe(editable, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      });
    }
    const ancestorSeen = new Set<Element>();
    for (
      let anc: Element | null = container ?? editable, depth = 0;
      anc && anc !== doc.body && anc !== doc.documentElement && depth < 16;
      anc = getFlatTreeParentElement(anc), depth += 1
    ) {
      if (anc !== editable && !ancestorSeen.has(anc)) {
        ancestorSeen.add(anc);
        mo.observe(anc, {
          attributeFilter: ['class', 'style'],
          attributes: true,
        });
      }
    }
    cleanups.push(() => mo.disconnect());
  }

  listen(doc, 'scroll', notify, { capture: true, passive: true });
  listen(doc, 'load', notify, true);
  if (includeSelection) listen(doc, 'selectionchange', notifySelection);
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
