import type { RefObject } from 'react';

import {
  ElementApi,
  type Descendant,
  type Editor,
  type NamedRootKey,
  type NodeKey,
  type Path,
  type ReadonlyAnchor,
} from '..';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from '../core/editor-runtime';
import { isEditorLensView } from '../core/lens-host';
import { getOwnerStore } from '../core/owner-store';
import { subscribeEditorViewState } from '../core/public-state';
import { readMountedRootViewEditors } from '../core/root-target';
import {
  createViewportRect,
  EDITOR_TO_ELEMENT,
  scheduleEditorDOMPhase,
  type ViewportRect,
} from '../dom/internal';
import {
  intersectClipChain,
  walkClipChain,
} from '../dom/plugin/dom-drag-scroll';
import { subscribeEditorDOMScope } from '../dom/plugin/dom-editor';
import { findDOMRootRuntime } from '../dom/plugin/dom-root-runtime';
import { getFlatTreeParentElement } from '../dom/utils/dom';
import { getViewPresentation } from '../editor-runtime-view';
import { getPathByNodeKey } from './editable/runtime-editor-api';
import {
  getPliteNodeElementByKey,
  getPliteNodeElementByPath,
} from './hooks/use-plite-node-ref';
import {
  getHeightMapAnchorHost,
  subscribeHeightMapAnchorHost,
} from './viewport-bridge';

/** 2D coordinate resolved from an anchor box. */
export type AnchorPoint = Readonly<{
  x: number;
  y: number;
}>;

/**
 * Layout-stable and viewport-accurate bounding-box measurement for one target.
 *
 * Both `layoutRect` and `relativeRect` use the reference `container`'s
 * padding-box origin (or document/viewport origin when no container is given).
 * `layoutRect` is CSSOM integer-rounded and 100% immune to CSS `transform`
 * animations on the target or intermediate wrappers (`null` for `position: fixed`).
 * `relativeRect` is subpixel-accurate across scroll, fractional widths, and
 * axis-aligned CSS scale/zoom (`null` when the container is rotated, skewed,
 * or scaled to zero).
 */
export type AnchorGeometry = Readonly<{
  clipRect: ViewportRect | null;
  containerScaleX: number | null;
  containerScaleY: number | null;
  /** True when synthesized from an unmounted virtualized HeightMap block instead of a live DOM element. */
  estimated: boolean;
  layoutRect: ViewportRect | null;
  relativeRect: ViewportRect | null;
  scrollLeft: number;
  scrollTop: number;
  viewportRect: ViewportRect;
  visible: boolean;
  visibleRect: ViewportRect | null;
}>;

/** Target describing an editor node, path anchor, DOM element, or named chrome slot. */
export type NodeAnchorTarget =
  | Readonly<{ key: NodeKey; kind: 'node-key'; root?: NamedRootKey }>
  | Readonly<{ id: string; kind: 'node-id'; root?: NamedRootKey }>
  | Readonly<{ kind: 'node-path'; path: Path; root?: NamedRootKey }>
  | Readonly<{ anchor: ReadonlyAnchor<Path>; kind: 'anchor' }>
  | Readonly<{ element: HTMLElement | null; kind: 'element' }>
  | Readonly<{ id: string; kind: 'named' }>;

/** Options controlling container coordinate space, view binding, and notification epsilon. */
export type AnchorGeometryOptions = Readonly<{
  containerRef?: RefObject<HTMLElement | null>;
  editableRef?: RefObject<HTMLElement | null>;
  epsilon?: number;
}>;

/** Imperative subscription controller for one anchored element's bounding-box geometry. */
export type AnchorGeometryOwner = Readonly<{
  activate: () => () => void;
  getServerSnapshot: () => null;
  getSnapshot: () => AnchorGeometry | null;
  measureNow: () => AnchorGeometry | null;
  refresh: () => void;
  subscribe: (
    listener: (geometry: AnchorGeometry | null) => void
  ) => () => void;
}>;

type AnchorGeometryOwnerInternal = AnchorGeometryOwner &
  Readonly<{
    reconcile: (target: NodeAnchorTarget | null, epsilon: number) => void;
  }>;

type NamedAnchorStore = {
  elements: Map<string, HTMLElement>;
  listeners: Set<() => void>;
};

const NAMED_ANCHOR_STORES = new WeakMap<object, NamedAnchorStore>();

const getNamedAnchorStore = (
  editor: EditorRuntimeCarrier
): NamedAnchorStore => {
  let store = NAMED_ANCHOR_STORES.get(editor);

  if (!store) {
    store = {
      elements: new Map(),
      listeners: new Set(),
    };
    NAMED_ANCHOR_STORES.set(editor, store);

    const owner = getEditorRuntimeOwner(editor);
    const ownerStore = getOwnerStore(owner as Editor);

    const createdStore = store;

    ownerStore.timelineCleanups ??= new Set();
    ownerStore.timelineCleanups.add(() => {
      createdStore.elements.clear();
      createdStore.listeners.clear();
    });
  }

  return store;
};

const notifyNamedAnchorStore = (store: NamedAnchorStore) => {
  for (const listener of [...store.listeners]) {
    if (store.listeners.has(listener)) listener();
  }
};

/**
 * Register a chrome or toolbar DOM element under a named anchor id scoped to
 * `editor` (presentation-scoped with owner fallback). Cleanup verifies element
 * identity so React remounts never clobber the replacement node.
 */
export const registerNamedAnchor = (
  editor: EditorRuntimeCarrier,
  id: string,
  element: HTMLElement | null
): (() => void) => {
  const store = getNamedAnchorStore(editor);

  if (!element) {
    if (store.elements.delete(id)) {
      notifyNamedAnchorStore(store);
    }

    return () => {};
  }

  const previous = store.elements.get(id);

  store.elements.set(id, element);
  if (previous !== element) {
    notifyNamedAnchorStore(store);
  }

  let active = true;

  return () => {
    if (!active) return;
    active = false;
    if (store.elements.get(id) === element) {
      store.elements.delete(id);
      notifyNamedAnchorStore(store);
    }
  };
};

/** Read the currently mounted DOM element for a named anchor id. */
export const getNamedAnchorElement = (
  editor: EditorRuntimeCarrier,
  id: string
): HTMLElement | null => {
  const local = NAMED_ANCHOR_STORES.get(editor)?.elements.get(id) ?? null;

  if (local?.isConnected) return local;

  const owner = getEditorRuntimeOwner(editor);

  if (owner !== editor) {
    const owned = NAMED_ANCHOR_STORES.get(owner)?.elements.get(id) ?? null;

    if (owned?.isConnected) return owned;
  }

  return null;
};

/** Subscribe to named anchor mount/unmount updates for `editor` and its owner. */
export const subscribeNamedAnchors = (
  editor: EditorRuntimeCarrier,
  listener: () => void
): (() => void) => {
  const localStore = getNamedAnchorStore(editor);
  const owner = getEditorRuntimeOwner(editor);
  const ownerStore = owner !== editor ? getNamedAnchorStore(owner) : null;

  localStore.listeners.add(listener);
  ownerStore?.listeners.add(listener);

  return () => {
    localStore.listeners.delete(listener);
    ownerStore?.listeners.delete(listener);
  };
};

/** Resolve a normalized `(ax, ay)` point inside a `ViewportRect` (defaults to center `0.5, 0.5`). */
export const resolveAnchorPoint = (
  rect: Pick<ViewportRect, 'height' | 'left' | 'top' | 'width'>,
  ax = 0.5,
  ay = 0.5
): AnchorPoint =>
  Object.freeze({
    x: rect.left + rect.width * ax,
    y: rect.top + rect.height * ay,
  });

const EVERYWHERE = Object.freeze({
  bottom: Infinity,
  height: Infinity,
  left: -Infinity,
  right: Infinity,
  top: -Infinity,
  width: Infinity,
});

const toViewportRect = (rect: DOMRect | DOMRectReadOnly): ViewportRect =>
  Object.freeze({
    bottom: rect.bottom,
    height: rect.height,
    left: rect.left,
    right: rect.right,
    top: rect.top,
    width: rect.width,
    x: rect.x,
    y: rect.y,
  });

const cutRect = (
  rect: Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>,
  clip: ViewportRect
): ViewportRect | null => {
  if (clip.right <= clip.left || clip.bottom <= clip.top) return null;
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);

  if (right < left || bottom < top) return null;
  if (
    rect.right > rect.left &&
    (rect.right <= clip.left || rect.left >= clip.right)
  ) {
    return null;
  }
  if (
    rect.bottom > rect.top &&
    (rect.bottom <= clip.top || rect.top >= clip.bottom)
  ) {
    return null;
  }

  return createViewportRect(left, top, right, bottom);
};

const parseTransformMatrix = (
  transform: string
): Readonly<{
  axisAligned: boolean;
  scaleX: number;
  scaleY: number;
}> | null => {
  if (!transform || transform === 'none') return null;

  if (typeof globalThis.DOMMatrixReadOnly === 'function') {
    try {
      const m = new globalThis.DOMMatrixReadOnly(transform);

      if (
        !Number.isFinite(m.m11) ||
        !Number.isFinite(m.m22) ||
        Math.abs(m.m12) > 1e-6 ||
        Math.abs(m.m13) > 1e-6 ||
        Math.abs(m.m14) > 1e-6 ||
        Math.abs(m.m21) > 1e-6 ||
        Math.abs(m.m23) > 1e-6 ||
        Math.abs(m.m24) > 1e-6 ||
        Math.abs(m.m31) > 1e-6 ||
        Math.abs(m.m32) > 1e-6 ||
        Math.abs(m.m34) > 1e-6
      ) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return {
        axisAligned: true,
        scaleX: Math.abs(m.m11),
        scaleY: Math.abs(m.m22),
      };
    } catch {
      // Fall through to regex parser for environments with partial DOMMatrix.
    }
  }

  const m2d = transform.match(/^matrix\(([^)]+)\)$/);

  if (m2d) {
    const nums = m2d[1]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));

    if (nums.length === 6 && nums.every(Number.isFinite)) {
      const [a, b, c, d] = nums as [number, number, number, number];

      if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return { axisAligned: true, scaleX: Math.abs(a), scaleY: Math.abs(d) };
    }
  }

  const m3d = transform.match(/^matrix3d\(([^)]+)\)$/);

  if (m3d) {
    const nums = m3d[1]
      .split(',')
      .map((part) => Number.parseFloat(part.trim()));

    if (nums.length === 16 && nums.every(Number.isFinite)) {
      const [m11, m12, m13, m14, m21, m22, m23, m24, m31, m32, , m34] = nums;

      if (
        Math.abs(m12) > 1e-6 ||
        Math.abs(m13) > 1e-6 ||
        Math.abs(m14) > 1e-6 ||
        Math.abs(m21) > 1e-6 ||
        Math.abs(m23) > 1e-6 ||
        Math.abs(m24) > 1e-6 ||
        Math.abs(m31) > 1e-6 ||
        Math.abs(m32) > 1e-6 ||
        Math.abs(m34) > 1e-6
      ) {
        return { axisAligned: false, scaleX: 0, scaleY: 0 };
      }

      return {
        axisAligned: true,
        scaleX: Math.abs(m11),
        scaleY: Math.abs(m22),
      };
    }
  }

  const scaleFn = transform.match(
    /^scale\(\s*([^,)\s]+)(?:\s*,\s*([^)\s]+))?\s*\)$/
  );

  if (scaleFn) {
    const sx = Number.parseFloat(scaleFn[1]);
    const sy = scaleFn[2] !== undefined ? Number.parseFloat(scaleFn[2]) : sx;

    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      return { axisAligned: true, scaleX: Math.abs(sx), scaleY: Math.abs(sy) };
    }
  }

  if (/\b(?:rotate|skew|matrix)/i.test(transform)) {
    return { axisAligned: false, scaleX: 0, scaleY: 0 };
  }

  return null;
};

const parseCssZoom = (style: CSSStyleDeclaration): number => {
  const raw = (style as CSSStyleDeclaration & { zoom?: string }).zoom;

  if (!raw || raw === 'normal' || raw === '1') return 1;
  if (raw.endsWith('%')) {
    const pct = Number.parseFloat(raw.slice(0, -1));

    return Number.isFinite(pct) && pct > 0 ? pct / 100 : 1;
  }

  const numeric = Number.parseFloat(raw);

  return Number.isFinite(numeric) && numeric > 0 ? numeric : 1;
};

const computeAxisAlignedScale = (
  container: HTMLElement,
  containerRect: ViewportRect
): Readonly<{ scaleX: number; scaleY: number }> | null => {
  const view = container.ownerDocument.defaultView;
  let cssScaleX = 1;
  let cssScaleY = 1;
  let hasExplicitCssScale = false;

  if (view?.getComputedStyle) {
    let cur: Element | null = container;

    while (cur) {
      const style = view.getComputedStyle(cur);
      const parsed = parseTransformMatrix(style.transform);

      if (parsed) {
        if (!parsed.axisAligned) return null;
        cssScaleX *= parsed.scaleX;
        cssScaleY *= parsed.scaleY;
        if (
          Math.abs(parsed.scaleX - 1) > 1e-6 ||
          Math.abs(parsed.scaleY - 1) > 1e-6
        ) {
          hasExplicitCssScale = true;
        }
      }

      const zoom = parseCssZoom(style);

      if (Math.abs(zoom - 1) > 1e-6) {
        cssScaleX *= zoom;
        cssScaleY *= zoom;
        hasExplicitCssScale = true;
      }

      cur = getFlatTreeParentElement(cur);
    }
  }

  if (
    !Number.isFinite(cssScaleX) ||
    !Number.isFinite(cssScaleY) ||
    cssScaleX <= 1e-6 ||
    cssScaleY <= 1e-6
  ) {
    return null;
  }

  if (hasExplicitCssScale) {
    return { scaleX: cssScaleX, scaleY: cssScaleY };
  }

  let scaleX = 1;
  let scaleY = 1;

  if (
    container.offsetWidth > 0 &&
    Math.abs(containerRect.width - container.offsetWidth) > 0.501
  ) {
    scaleX = containerRect.width / container.offsetWidth;
  }
  if (
    container.offsetHeight > 0 &&
    Math.abs(containerRect.height - container.offsetHeight) > 0.501
  ) {
    scaleY = containerRect.height / container.offsetHeight;
  }

  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 1e-6 ||
    scaleY <= 1e-6
  ) {
    return null;
  }

  return { scaleX, scaleY };
};

const isFixedPositioned = (element: HTMLElement): boolean => {
  const view = element.ownerDocument.defaultView;

  return Boolean(view?.getComputedStyle?.(element).position === 'fixed');
};

const collectLayoutChain = (
  node: HTMLElement
): Map<HTMLElement | null, Readonly<{ x: number; y: number }>> => {
  const chain = new Map<
    HTMLElement | null,
    Readonly<{ x: number; y: number }>
  >();
  let x = 0;
  let y = 0;
  let cur: HTMLElement | null = node;
  let guard = 0;

  chain.set(node, { x: 0, y: 0 });

  while (cur && guard < 256) {
    guard += 1;
    if (isFixedPositioned(cur)) {
      break;
    }

    x += cur.offsetLeft;
    y += cur.offsetTop;

    const parent = cur.offsetParent as HTMLElement | null;

    if (parent) {
      x += parent.clientLeft;
      y += parent.clientTop;
      chain.set(parent, { x, y });
      cur = parent;
      continue;
    }

    const rootNode: Node = cur.getRootNode();

    if (rootNode.nodeType === 11 && 'host' in rootNode) {
      const { host } = rootNode as ShadowRoot;

      if (host.nodeType === 1) {
        const hostEl = host as HTMLElement;

        x += hostEl.clientLeft;
        y += hostEl.clientTop;
        chain.set(hostEl, { x, y });
        cur = hostEl;
        continue;
      }
    }

    chain.set(null, { x, y });
    break;
  }

  return chain;
};

const computeLayoutRect = (
  element: HTMLElement,
  container: HTMLElement | null
): ViewportRect | null => {
  if (!element.isConnected || isFixedPositioned(element)) return null;

  const elChain = collectLayoutChain(element);

  if (!container) {
    const docOrigin = elChain.get(null);

    if (!docOrigin) return null;

    return createViewportRect(
      docOrigin.x,
      docOrigin.y,
      docOrigin.x + element.offsetWidth,
      docOrigin.y + element.offsetHeight
    );
  }

  if (!container.isConnected) return null;

  const containerChain = collectLayoutChain(container);

  for (const [ancestor, elPos] of elChain) {
    const containerPos = containerChain.get(ancestor);

    if (!containerPos) continue;

    const left = elPos.x - containerPos.x - container.clientLeft;
    const top = elPos.y - containerPos.y - container.clientTop;

    return createViewportRect(
      left,
      top,
      left + element.offsetWidth,
      top + element.offsetHeight
    );
  }

  return null;
};

const readCumulativeScroll = (
  element: HTMLElement,
  container: HTMLElement | null
): Readonly<{ scrollLeft: number; scrollTop: number }> => {
  if (!container) {
    const doc = element.ownerDocument;
    const scrolling = doc.scrollingElement;
    const view = doc.defaultView;

    return {
      scrollLeft: scrolling?.scrollLeft ?? view?.scrollX ?? 0,
      scrollTop: scrolling?.scrollTop ?? view?.scrollY ?? 0,
    };
  }

  let { scrollLeft } = container;
  let { scrollTop } = container;
  let cur: Element | null = getFlatTreeParentElement(element);
  let reachedContainer = false;
  let innerLeft = 0;
  let innerTop = 0;
  let guard = 0;

  while (cur && guard < 256) {
    guard += 1;
    if (cur === container) {
      reachedContainer = true;
      break;
    }
    innerLeft += cur.scrollLeft;
    innerTop += cur.scrollTop;
    cur = getFlatTreeParentElement(cur);
  }

  if (reachedContainer) {
    scrollLeft += innerLeft;
    scrollTop += innerTop;
  }

  return { scrollLeft, scrollTop };
};

type TargetClipResult =
  | Readonly<{ clipRect: ViewportRect | null; kind: 'bounded' }>
  | Readonly<{ kind: 'unbounded' }>;

const readTargetClipRect = (element: HTMLElement): TargetClipResult => {
  const chain = walkClipChain(element, { self: false });

  if (!chain) return { kind: 'unbounded' };

  const docEl = element.ownerDocument.documentElement;

  if (docEl.clientWidth > 0 || docEl.clientHeight > 0) {
    return {
      clipRect: intersectClipChain(chain, EVERYWHERE),
      kind: 'bounded',
    };
  }
  if (chain.boxes.length === 0) return { kind: 'unbounded' };

  let left = -Infinity;
  let top = -Infinity;
  let right = Infinity;
  let bottom = Infinity;

  for (const box of chain.boxes) {
    const clip = box.element.getBoundingClientRect();

    if (box.x) {
      left = Math.max(left, clip.left + box.clientLeft);
      right = Math.min(right, clip.left + box.clientLeft + box.clientWidth);
    }
    if (box.y) {
      top = Math.max(top, clip.top + box.clientTop);
      bottom = Math.min(bottom, clip.top + box.clientTop + box.clientHeight);
    }
  }

  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom)
  ) {
    return { kind: 'unbounded' };
  }

  return {
    clipRect:
      right >= left && bottom >= top
        ? createViewportRect(left, top, right, bottom)
        : null,
    kind: 'bounded',
  };
};

/**
 * Synchronously measure an element's layout-stable `layoutRect`, scale-normalized
 * `relativeRect`, live `viewportRect`, container scale, scroll offsets, and
 * clip-chain visibility.
 */
export const measureElementAnchorGeometry = (
  element: HTMLElement,
  options?: Readonly<{
    clipRect?: ViewportRect | null;
    container?: HTMLElement | null;
  }>
): AnchorGeometry => {
  const container = options?.container ?? null;
  const viewportRect = toViewportRect(element.getBoundingClientRect());
  const layoutRect = computeLayoutRect(element, container);

  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;

  if (container) {
    const containerRect = toViewportRect(container.getBoundingClientRect());
    const scale = computeAxisAlignedScale(container, containerRect);

    if (!scale) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
    } else {
      containerScaleX = scale.scaleX;
      containerScaleY = scale.scaleY;
      const left =
        (viewportRect.left - containerRect.left) / scale.scaleX -
        container.clientLeft;
      const top =
        (viewportRect.top - containerRect.top) / scale.scaleY -
        container.clientTop;
      const width = viewportRect.width / scale.scaleX;
      const height = viewportRect.height / scale.scaleY;

      relativeRect = createViewportRect(left, top, left + width, top + height);
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(element, container);
  let clipRect: ViewportRect | null;
  let visibleRect: ViewportRect | null;

  if (options?.clipRect !== undefined) {
    ({ clipRect } = options);
    visibleRect = clipRect ? cutRect(viewportRect, clipRect) : null;
  } else {
    const targetClip = readTargetClipRect(element);

    if (targetClip.kind === 'unbounded') {
      clipRect = null;
      visibleRect = viewportRect;
    } else {
      ({ clipRect } = targetClip);
      visibleRect = clipRect ? cutRect(viewportRect, clipRect) : null;
    }
  }

  const visible =
    visibleRect !== null &&
    (visibleRect.width > 0 ||
      visibleRect.height > 0 ||
      (viewportRect.width === 0 && viewportRect.height === 0));

  return Object.freeze({
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: false,
    layoutRect,
    relativeRect,
    scrollLeft,
    scrollTop,
    viewportRect,
    visible,
    visibleRect: visible ? visibleRect : null,
  });
};

const isNumberWithin = (
  left: number | null,
  right: number | null,
  epsilon: number
): boolean => {
  if (left === right) return true;
  if (left === null || right === null) return false;

  return Math.abs(left - right) <= epsilon;
};

const isRectWithin = (
  left: ViewportRect | null,
  right: ViewportRect | null,
  epsilon: number
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    Math.abs(left.left - right.left) <= epsilon &&
    Math.abs(left.top - right.top) <= epsilon &&
    Math.abs(left.width - right.width) <= epsilon &&
    Math.abs(left.height - right.height) <= epsilon &&
    Math.abs(left.right - right.right) <= epsilon &&
    Math.abs(left.bottom - right.bottom) <= epsilon
  );
};

const isAnchorGeometryEqual = (
  left: AnchorGeometry | null,
  right: AnchorGeometry | null,
  epsilon: number
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.visible === right.visible &&
    left.estimated === right.estimated &&
    isNumberWithin(left.containerScaleX, right.containerScaleX, epsilon) &&
    isNumberWithin(left.containerScaleY, right.containerScaleY, epsilon) &&
    isNumberWithin(left.scrollLeft, right.scrollLeft, epsilon) &&
    isNumberWithin(left.scrollTop, right.scrollTop, epsilon) &&
    isRectWithin(left.viewportRect, right.viewportRect, epsilon) &&
    isRectWithin(left.layoutRect, right.layoutRect, epsilon) &&
    isRectWithin(left.relativeRect, right.relativeRect, epsilon) &&
    isRectWithin(left.clipRect, right.clipRect, epsilon) &&
    isRectWithin(left.visibleRect, right.visibleRect, epsilon)
  );
};

const resolveViewAndEditable = (
  editor: EditorRuntimeCarrier,
  editable: HTMLElement | null | undefined,
  requestedRoot: NamedRootKey | undefined
): Readonly<{ editable: HTMLElement; view: Editor }> | null => {
  const owner = getEditorRuntimeOwner(editor);
  const editorAsView = editor as unknown as Editor;
  const expectedPresentation = getViewPresentation(editorAsView);
  const expectedLens = isEditorLensView(editorAsView);

  const matchesView = (candidate: Editor): boolean => {
    if (getEditorRuntimeOwner(candidate) !== owner) return false;
    if (isEditorLensView(candidate) !== expectedLens) return false;
    if (getViewPresentation(candidate) !== expectedPresentation) return false;
    if (
      requestedRoot !== undefined &&
      getEditorRuntimeRoot(candidate) !== requestedRoot
    ) {
      return false;
    }

    return true;
  };

  if (editable) {
    if (!editable.isConnected) return null;

    const candidates = [editorAsView, ...readMountedRootViewEditors(owner)];

    for (const candidate of candidates) {
      if (EDITOR_TO_ELEMENT.get(candidate) !== editable) continue;
      if (!matchesView(candidate)) continue;

      return { editable, view: candidate };
    }

    return null;
  }

  const directEditable = EDITOR_TO_ELEMENT.get(editorAsView) ?? null;

  if (directEditable?.isConnected && matchesView(editorAsView)) {
    return { editable: directEditable, view: editorAsView };
  }

  for (const candidate of readMountedRootViewEditors(owner)) {
    if (!matchesView(candidate)) continue;

    const mounted = EDITOR_TO_ELEMENT.get(candidate) ?? null;

    if (mounted?.isConnected) {
      return { editable: mounted, view: candidate };
    }
  }

  return null;
};

const findElementPathById = (
  children: readonly Descendant[],
  id: string,
  prefix: readonly number[] = []
): Path | null => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (!ElementApi.isElement(child)) continue;

    const nextPath = [...prefix, i];

    if ((child as Readonly<{ id?: unknown }>).id === id) {
      return nextPath;
    }

    const nested = findElementPathById(child.children, id, nextPath);

    if (nested) return nested;
  }

  return null;
};

const findNodePathByIdInView = (
  view: Editor,
  id: string,
  expectedRoot: NamedRootKey | undefined
): Path | null =>
  view.read((state) => {
    const indexed = state.nodes.byId(id);

    if (
      indexed &&
      (expectedRoot === undefined ||
        indexed.root === undefined ||
        indexed.root === expectedRoot)
    ) {
      return indexed.path;
    }

    return findElementPathById(state.nodes.children(), id);
  });

/**
 * Resolve a `NodeAnchorTarget` to its currently mounted `HTMLElement` while
 * strictly honoring the requesting editor view's lens and root confinement.
 */
export const resolveAnchorElement = (
  editor: EditorRuntimeCarrier,
  target: NodeAnchorTarget,
  editable?: HTMLElement | null
): HTMLElement | null => {
  if (target.kind === 'element') {
    return target.element?.isConnected ? target.element : null;
  }
  if (target.kind === 'named') {
    return getNamedAnchorElement(editor, target.id);
  }

  const requestedRoot =
    target.kind === 'anchor'
      ? undefined
      : (target.root ?? getEditorRuntimeRoot(editor as unknown as Editor));
  const resolved = resolveViewAndEditable(editor, editable, requestedRoot);

  if (!resolved) return null;

  const { editable: resolvedEditable, view } = resolved;
  let element: HTMLElement | null = null;

  if (target.kind === 'node-key') {
    element = getPliteNodeElementByKey(view, target.key, resolvedEditable);
  } else if (target.kind === 'node-path') {
    element = getPliteNodeElementByPath(view, target.path, resolvedEditable);
  } else if (target.kind === 'node-id') {
    const path = findNodePathByIdInView(view, target.id, requestedRoot);

    element = path
      ? getPliteNodeElementByPath(view, path, resolvedEditable)
      : null;
  } else {
    try {
      const path = target.anchor.resolve(view);

      element = path
        ? getPliteNodeElementByPath(view, path, resolvedEditable)
        : null;
    } catch {
      return null;
    }
  }

  if (!element?.isConnected || !resolvedEditable.contains(element)) {
    return null;
  }

  return element;
};

const resolveOffscreenTargetPath = (
  view: Editor,
  target: NodeAnchorTarget,
  requestedRoot: NamedRootKey | undefined
): Path | null => {
  if (target.kind === 'element' || target.kind === 'named') return null;

  if (target.kind === 'node-key') {
    const path = getPathByNodeKey(view, target.key);

    return path && path.length > 0 ? path : null;
  }

  if (target.kind === 'node-path') {
    if (target.path.length === 0) return null;

    return view.read((state) =>
      state.nodes.get(target.path) ? target.path : null
    );
  }

  if (target.kind === 'node-id') {
    const path = findNodePathByIdInView(view, target.id, requestedRoot);

    return path && path.length > 0 ? path : null;
  }

  try {
    const path = target.anchor.resolve(view);

    return path && path.length > 0 ? path : null;
  } catch {
    return null;
  }
};

const measureOffscreenHeightMapAnchorGeometry = (
  view: Editor,
  editable: HTMLElement,
  target: NodeAnchorTarget,
  requestedRoot: NamedRootKey | undefined,
  container: HTMLElement | null
): AnchorGeometry | null => {
  const host = getHeightMapAnchorHost(editable);

  if (!host) return null;

  const path = resolveOffscreenTargetPath(view, target, requestedRoot);

  if (!path) return null;

  const topLevelIndex = path[0];

  if (typeof topLevelIndex !== 'number') return null;

  const blockRect = host.getBlockRect(topLevelIndex);

  if (!blockRect) return null;

  const editableViewport = toViewportRect(editable.getBoundingClientRect());
  const editableScale = computeAxisAlignedScale(editable, editableViewport);
  const scaleX = editableScale?.scaleX ?? 1;
  const scaleY = editableScale?.scaleY ?? 1;
  const viewportLeft =
    editableViewport.left + (editable.clientLeft + blockRect.left) * scaleX;
  const viewportTop =
    editableViewport.top + (editable.clientTop + blockRect.top) * scaleY;
  const viewportRect = createViewportRect(
    viewportLeft,
    viewportTop,
    viewportLeft + blockRect.width * scaleX,
    viewportTop + blockRect.height * scaleY
  );
  const editableLayout = computeLayoutRect(editable, container);
  const layoutRect = editableLayout
    ? createViewportRect(
        editableLayout.left + editable.clientLeft + blockRect.left,
        editableLayout.top + editable.clientTop + blockRect.top,
        editableLayout.left +
          editable.clientLeft +
          blockRect.left +
          blockRect.width,
        editableLayout.top +
          editable.clientTop +
          blockRect.top +
          blockRect.height
      )
    : null;

  let containerScaleX: number | null = 1;
  let containerScaleY: number | null = 1;
  let relativeRect: ViewportRect | null = viewportRect;

  if (container) {
    const containerRect = toViewportRect(container.getBoundingClientRect());
    const scale = computeAxisAlignedScale(container, containerRect);

    if (!scale) {
      containerScaleX = null;
      containerScaleY = null;
      relativeRect = null;
    } else {
      containerScaleX = scale.scaleX;
      containerScaleY = scale.scaleY;
      const relLeft =
        (viewportRect.left - containerRect.left) / scale.scaleX -
        container.clientLeft;
      const relTop =
        (viewportRect.top - containerRect.top) / scale.scaleY -
        container.clientTop;
      const relWidth = viewportRect.width / scale.scaleX;
      const relHeight = viewportRect.height / scale.scaleY;

      relativeRect = createViewportRect(
        relLeft,
        relTop,
        relLeft + relWidth,
        relTop + relHeight
      );
    }
  }

  const { scrollLeft, scrollTop } = readCumulativeScroll(editable, container);
  const targetClip = readTargetClipRect(editable);
  const clipRect = targetClip.kind === 'unbounded' ? null : targetClip.clipRect;

  return Object.freeze({
    clipRect,
    containerScaleX,
    containerScaleY,
    estimated: true,
    layoutRect,
    relativeRect,
    scrollLeft,
    scrollTop,
    viewportRect,
    visible: false,
    visibleRect: null,
  });
};

export const areAnchorTargetsEqual = (
  left: NodeAnchorTarget | null,
  right: NodeAnchorTarget | null
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.kind !== right.kind) return false;

  switch (left.kind) {
    case 'anchor': {
      return left.anchor === (right as typeof left).anchor;
    }
    case 'element': {
      return left.element === (right as typeof left).element;
    }
    case 'named': {
      return left.id === (right as typeof left).id;
    }
    case 'node-id': {
      const other = right as typeof left;

      return left.id === other.id && left.root === other.root;
    }
    case 'node-key': {
      const other = right as typeof left;

      return left.key === other.key && left.root === other.root;
    }
    case 'node-path': {
      const other = right as typeof left;

      return (
        left.root === other.root &&
        left.path.length === other.path.length &&
        left.path.every((segment, index) => segment === other.path[index])
      );
    }
    default: {
      return false;
    }
  }
};

const isModelTarget = (target: NodeAnchorTarget | null): boolean =>
  target !== null && target.kind !== 'element' && target.kind !== 'named';

const validateEpsilon = (epsilon: number | undefined): number => {
  if (epsilon === undefined) return 0;
  if (typeof epsilon !== 'number' || !Number.isFinite(epsilon) || epsilon < 0) {
    throw new RangeError('epsilon must be a finite number >= 0.');
  }

  return epsilon;
};

/**
 * Create an imperative anchor geometry owner that tracks scroll, resize,
 * visualViewport zoom, webfont loading, media load reflows, DOM mutations,
 * AST commits, and named-anchor mount/unmount events.
 */
export function createAnchorGeometryOwner(
  editor: EditorRuntimeCarrier,
  initialTarget: NodeAnchorTarget | null,
  options?: AnchorGeometryOptions
): AnchorGeometryOwner {
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;

  let target = initialTarget;
  let epsilon = validateEpsilon(options?.epsilon);
  let snapshot: AnchorGeometry | null = null;
  let activeLeases = 0;

  const listeners = new Set<(geometry: AnchorGeometry | null) => void>();

  let cancelScheduled: (() => void) | null = null;
  let observedTarget: HTMLElement | null = null;
  let observedContainer: HTMLElement | null = null;
  let observedEditable: HTMLElement | null = null;
  let observedRuntime: ReturnType<typeof findDOMRootRuntime> | null = null;
  let observedDoc: Document | null = null;
  const observedShadowRoots = new Set<ShadowRoot>();

  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  let stopCommit: (() => void) | null = null;
  let stopViewState: (() => void) | null = null;
  let stopDomScope: (() => void) | null = null;
  let stopLayout: (() => void) | null = null;
  let stopHeightMapHost: (() => void) | null = null;
  let stopNamedAnchors: (() => void) | null = null;
  let stopFontsListener: (() => void) | null = null;
  let stopLoadListener: (() => void) | null = null;

  const resolveCurrentBinding = () => {
    if (!target) {
      return {
        container: containerRef?.current?.isConnected
          ? containerRef.current
          : null,
        editable: editableRef?.current?.isConnected
          ? editableRef.current
          : null,
        element: null,
        requestedRoot: undefined as NamedRootKey | undefined,
        view: null as Editor | null,
      };
    }

    const explicitEditable = editableRef?.current?.isConnected
      ? editableRef.current
      : null;
    const requestedRoot =
      target.kind === 'node-key' ||
      target.kind === 'node-id' ||
      target.kind === 'node-path'
        ? (target.root ?? getEditorRuntimeRoot(editor as unknown as Editor))
        : undefined;
    const viewMatch = resolveViewAndEditable(
      editor,
      explicitEditable,
      requestedRoot
    );
    const editable = viewMatch?.editable ?? explicitEditable;
    const element = resolveAnchorElement(editor, target, editable);
    const explicitContainer = containerRef?.current?.isConnected
      ? containerRef.current
      : null;
    const container = containerRef !== undefined ? explicitContainer : editable;

    return {
      container,
      editable,
      element,
      requestedRoot,
      view: viewMatch?.view ?? null,
    };
  };

  const cancelPendingSchedule = () => {
    if (cancelScheduled) {
      const cancel = cancelScheduled;

      cancelScheduled = null;
      cancel();
    }
  };

  const notifyListeners = (next: AnchorGeometry | null) => {
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener(next);
    }
  };

  const publishMeasurement = (): AnchorGeometry | null => {
    const { container, editable, element, requestedRoot, view } =
      resolveCurrentBinding();
    const next = element?.isConnected
      ? measureElementAnchorGeometry(element, { container })
      : target && view && editable?.isConnected
        ? measureOffscreenHeightMapAnchorGeometry(
            view,
            editable,
            target,
            requestedRoot,
            container
          )
        : null;

    if (isAnchorGeometryEqual(snapshot, next, epsilon)) {
      return snapshot;
    }

    snapshot = next;
    notifyListeners(next);

    return next;
  };

  const scheduleMeasure = () => {
    if (activeLeases === 0 || cancelScheduled) return;

    const { editable, view } = resolveCurrentBinding();
    const runtime = editable?.isConnected ? findDOMRootRuntime(editable) : null;

    if (
      view &&
      editable?.isConnected &&
      runtime?.connected &&
      EDITOR_TO_ELEMENT.get(view) === editable
    ) {
      cancelScheduled = scheduleEditorDOMPhase(
        view,
        'dom-read',
        'Anchor geometry',
        () => {
          cancelScheduled = null;
          if (activeLeases === 0) return;
          syncObservers();
          publishMeasurement();
        },
        { timing: 'animation-frame' }
      );
      return;
    }

    const win =
      observedDoc?.defaultView ??
      (typeof window !== 'undefined' ? window : null);

    if (win && typeof win.requestAnimationFrame === 'function') {
      const handle = win.requestAnimationFrame(() => {
        cancelScheduled = null;
        if (activeLeases === 0) return;
        syncObservers();
        publishMeasurement();
      });

      cancelScheduled = () => {
        win.cancelAnimationFrame(handle);
      };
      return;
    }

    const timer = globalThis.setTimeout(() => {
      cancelScheduled = null;
      if (activeLeases === 0) return;
      syncObservers();
      publishMeasurement();
    }, 16);

    cancelScheduled = () => {
      globalThis.clearTimeout(timer);
    };
  };

  const onWindowOrScrollEvent = () => {
    scheduleMeasure();
  };

  const teardownDocumentListeners = () => {
    if (observedDoc) {
      const win = observedDoc.defaultView;

      observedDoc.removeEventListener('scroll', onWindowOrScrollEvent, true);
      win?.removeEventListener('resize', onWindowOrScrollEvent);
      win?.visualViewport?.removeEventListener('resize', onWindowOrScrollEvent);
      win?.visualViewport?.removeEventListener('scroll', onWindowOrScrollEvent);
      observedDoc = null;
    }

    for (const root of observedShadowRoots) {
      root.removeEventListener('scroll', onWindowOrScrollEvent, true);
    }
    observedShadowRoots.clear();

    stopFontsListener?.();
    stopFontsListener = null;
    stopLoadListener?.();
    stopLoadListener = null;
  };

  const teardownAllObservers = () => {
    cancelPendingSchedule();
    resizeObserver?.disconnect();
    resizeObserver = null;
    mutationObserver?.disconnect();
    mutationObserver = null;
    stopCommit?.();
    stopCommit = null;
    stopViewState?.();
    stopViewState = null;
    stopDomScope?.();
    stopDomScope = null;
    stopLayout?.();
    stopLayout = null;
    stopHeightMapHost?.();
    stopHeightMapHost = null;
    stopNamedAnchors?.();
    stopNamedAnchors = null;
    teardownDocumentListeners();
    observedTarget = null;
    observedContainer = null;
    observedEditable = null;
    observedRuntime = null;
  };

  const syncObservers = () => {
    if (activeLeases === 0) return;

    const { container, editable, element, view } = resolveCurrentBinding();
    const doc =
      element?.ownerDocument ??
      container?.ownerDocument ??
      editable?.ownerDocument ??
      (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView ?? null;

    if (doc && doc !== observedDoc) {
      teardownDocumentListeners();
      observedDoc = doc;
      doc.addEventListener('scroll', onWindowOrScrollEvent, {
        capture: true,
        passive: true,
      });
      win?.addEventListener('resize', onWindowOrScrollEvent, { passive: true });
      win?.visualViewport?.addEventListener('resize', onWindowOrScrollEvent, {
        passive: true,
      });
      win?.visualViewport?.addEventListener('scroll', onWindowOrScrollEvent, {
        passive: true,
      });

      const { fonts } = doc;

      if (fonts) {
        let fontsCancelled = false;
        const onFontsDone = () => {
          if (!fontsCancelled) scheduleMeasure();
        };

        void fonts.ready.then(onFontsDone);
        fonts.addEventListener?.('loadingdone', onFontsDone);
        stopFontsListener = () => {
          fontsCancelled = true;
          fonts.removeEventListener?.('loadingdone', onFontsDone);
        };
      }

      const onCaptureLoad = () => {
        scheduleMeasure();
      };

      doc.addEventListener('load', onCaptureLoad, true);
      stopLoadListener = () => {
        doc.removeEventListener('load', onCaptureLoad, true);
      };
    }

    const nextRuntime = editable ? findDOMRootRuntime(editable) : null;

    if (
      element !== observedTarget ||
      container !== observedContainer ||
      editable !== observedEditable ||
      nextRuntime !== observedRuntime
    ) {
      if (editable !== observedEditable || nextRuntime !== observedRuntime) {
        cancelPendingSchedule();
      }
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();

      if (win?.ResizeObserver) {
        resizeObserver ??= new win.ResizeObserver(scheduleMeasure);
        const toObserve = new Set<HTMLElement>();

        if (element) toObserve.add(element);
        if (container) toObserve.add(container);
        if (editable) toObserve.add(editable);
        for (const node of toObserve) {
          resizeObserver.observe(node);
        }
      }

      if (win?.MutationObserver && (element || container)) {
        mutationObserver ??= new win.MutationObserver(scheduleMeasure);
        const mutationTarget = container ?? element;

        if (mutationTarget) {
          mutationObserver.observe(mutationTarget, {
            attributeFilter: ['class', 'style'],
            attributes: true,
            childList: mutationTarget !== editable,
          });
        }
      }

      const nextShadowRoots = new Set<ShadowRoot>();

      if (win?.ShadowRoot) {
        for (const seed of [element, container, editable]) {
          let cur: Element | null = seed;

          while (cur) {
            const rootNode = cur.getRootNode();

            if (rootNode instanceof win.ShadowRoot) {
              nextShadowRoots.add(rootNode);
            }
            cur = getFlatTreeParentElement(cur);
          }
        }
      }

      for (const prevRoot of observedShadowRoots) {
        if (!nextShadowRoots.has(prevRoot)) {
          prevRoot.removeEventListener('scroll', onWindowOrScrollEvent, true);
          observedShadowRoots.delete(prevRoot);
        }
      }
      for (const nextRoot of nextShadowRoots) {
        if (!observedShadowRoots.has(nextRoot)) {
          nextRoot.addEventListener('scroll', onWindowOrScrollEvent, {
            capture: true,
            passive: true,
          });
          observedShadowRoots.add(nextRoot);
        }
      }

      stopLayout?.();
      stopLayout = null;
      if (nextRuntime?.connected) {
        stopLayout = nextRuntime.subscribeLayout(scheduleMeasure);
      }

      stopHeightMapHost?.();
      stopHeightMapHost = null;
      if (editable) {
        stopHeightMapHost = subscribeHeightMapAnchorHost(
          editable,
          scheduleMeasure
        );
      }

      observedTarget = element;
      observedContainer = container;
      observedEditable = editable;
      observedRuntime = nextRuntime;
    }

    if (!stopDomScope) {
      stopDomScope = subscribeEditorDOMScope(editor, () => {
        cancelPendingSchedule();
        syncObservers();
        scheduleMeasure();
      });
    }

    if (target?.kind === 'named' && !stopNamedAnchors) {
      stopNamedAnchors = subscribeNamedAnchors(editor, () => {
        syncObservers();
        scheduleMeasure();
      });
    } else if (target?.kind !== 'named' && stopNamedAnchors) {
      stopNamedAnchors();
      stopNamedAnchors = null;
    }

    if (isModelTarget(target)) {
      const subscribeEditor = view ?? (editor as unknown as Editor);

      if (
        !stopCommit &&
        typeof subscribeEditor.subscribeCommit === 'function'
      ) {
        stopCommit = subscribeEditor.subscribeCommit(() => {
          scheduleMeasure();
        });
      }
      if (!stopViewState) {
        stopViewState = subscribeEditorViewState(subscribeEditor, () => {
          scheduleMeasure();
        });
      }
    } else {
      stopCommit?.();
      stopCommit = null;
      stopViewState?.();
      stopViewState = null;
    }
  };

  const measureNow = (): AnchorGeometry | null => {
    cancelPendingSchedule();
    if (activeLeases > 0) {
      syncObservers();
    }

    return publishMeasurement();
  };

  const refresh = () => {
    if (activeLeases === 0) return;

    syncObservers();
    publishMeasurement();
  };

  const owner: AnchorGeometryOwnerInternal = {
    activate() {
      activeLeases += 1;
      if (activeLeases === 1) {
        syncObservers();
        publishMeasurement();
      }
      let released = false;

      return () => {
        if (released) return;
        released = true;
        activeLeases -= 1;
        if (activeLeases === 0) {
          cancelPendingSchedule();
        }
        queueMicrotask(() => {
          if (activeLeases > 0) return;
          teardownAllObservers();
          snapshot = null;
        });
      };
    },
    getServerSnapshot: () => null,
    getSnapshot: () => snapshot,
    measureNow,
    reconcile(nextTarget, nextEpsilon) {
      const normalizedEpsilon = validateEpsilon(nextEpsilon);
      const targetChanged = !areAnchorTargetsEqual(target, nextTarget);
      const epsilonChanged = epsilon !== normalizedEpsilon;

      if (!targetChanged && !epsilonChanged) return;

      target = nextTarget;
      epsilon = normalizedEpsilon;

      if (targetChanged) {
        stopCommit?.();
        stopCommit = null;
        stopViewState?.();
        stopViewState = null;
      }

      if (activeLeases > 0) {
        syncObservers();
        publishMeasurement();
      }
    },
    refresh,
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  return owner;
}

export const reconcileAnchorGeometryOwner = (
  owner: AnchorGeometryOwner,
  target: NodeAnchorTarget | null,
  epsilon: number | undefined
): void => {
  (owner as AnchorGeometryOwnerInternal).reconcile(target, epsilon ?? 0);
};
