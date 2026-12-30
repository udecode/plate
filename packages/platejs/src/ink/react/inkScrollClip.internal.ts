import type { InkMark, InkSample } from '..';
import { type Editor, type NodeKey, nodeOf } from '../../core';
import {
  boundsOfPolylines,
  type InkClipRect,
} from '../lib/inkGeometry.internal';
import type { InkBox, InkPlacement } from '../lib/inkMatch.internal';
import { idOf } from '../lib/inkPlaces.internal';
import { findBlockById } from '../lib/inkRecords.internal';
import { readInkDomNodeKey, resolveInkDOMNode } from './inkLayerHost.internal';
import { type InkLayerOrigin, inkBoxIn } from './inkMeasure.internal';

const getOwnerWindow = (node: Node | null | undefined): Window | null =>
  node?.ownerDocument?.defaultView ??
  (typeof window !== 'undefined' ? window : null);

const isHTMLElementNode = (
  node: unknown,
  win: Window | null
): node is HTMLElement => {
  if (!node || typeof node !== 'object') return false;
  const winRecord = win as unknown as Readonly<{
    HTMLElement?: typeof HTMLElement;
  }> | null;
  const Ctor = winRecord?.HTMLElement ?? globalThis.HTMLElement;
  return typeof Ctor === 'function' ? node instanceof Ctor : false;
};

const OVERFLOW_CLIPS = /(?:auto|scroll|hidden|clip)/;

const clipsCssAxes = (
  style: CSSStyleDeclaration | null,
  _node: Element
): Readonly<{ x: boolean; y: boolean }> => {
  if (!style) return { x: false, y: false };
  const x = OVERFLOW_CLIPS.test(style.overflowX || style.overflow || '');
  const y = OVERFLOW_CLIPS.test(style.overflowY || style.overflow || '');
  return { x, y };
};

const isCssContainingBlock = (style: CSSStyleDeclaration | null | undefined) =>
  Boolean(
    style &&
    ((style.transform && style.transform !== 'none') ||
      (style.perspective && style.perspective !== 'none') ||
      (style.filter && style.filter !== 'none') ||
      (style.contain &&
        /\b(?:layout|paint|strict|content)\b/.test(style.contain)))
  );

export type InkClipAncestor = Readonly<{
  clipsX: boolean;
  clipsY: boolean;
  element: HTMLElement;
}>;

export type InkPinChain = Readonly<{
  clipAncestors: readonly InkClipAncestor[];
  host: HTMLElement | undefined;
}>;

export type InkElementBoxes = Readonly<{
  border: InkBox;
  client: InkBox;
  scaleX: number;
  scaleY: number;
}>;

export type InkScrollPin = Readonly<{
  at: InkLayerOrigin;
  clipAncestors: readonly InkClipAncestor[];
  element: HTMLElement;
  scrollLeft: number;
  scrollTop: number;
}>;

const STICKY_OR_FIXED = /sticky|fixed/;
export const INK_BLOCK_SELECTOR =
  '[data-editor-node="element"]:not([data-editor-inline], span[data-editor-void="true"])';
const AUTO = new Set(['', 'auto']);

export const isVirtualizedEditable = (editable: HTMLElement): boolean =>
  editable.getAttribute('data-editor-virtualized') === 'true';

export const isVirtualizedSpacer = (
  element: Element,
  editable: HTMLElement
): boolean =>
  isVirtualizedEditable(editable) &&
  element.parentElement === editable &&
  (element.hasAttribute('data-editor-viewport-spacer') ||
    element.hasAttribute('data-editor-viewport-boundary') ||
    (!element.hasAttribute('data-editor-node') &&
      !element.hasAttribute('data-editor-virtualized-item-key') &&
      element.querySelector('[data-editor-node="element"]') === null));

export const stacksEditableChildren = (
  editable: HTMLElement,
  style: CSSStyleDeclaration
): boolean =>
  !isVirtualizedEditable(editable) &&
  !/flex|grid|table/.test(style.display) &&
  AUTO.has(style.columnCount) &&
  AUTO.has(style.columnWidth);

export const firstChildEndingBelow = (
  children: HTMLCollection,
  y: number
): number => {
  let from = 0;
  let to = children.length;

  while (from < to) {
    const mid = (from + to) >> 1;

    if (children[mid].getBoundingClientRect().bottom < y) from = mid + 1;
    else to = mid;
  }

  return from;
};

export const lowestBlockElements = (
  element: HTMLElement,
  cache: WeakMap<Element, readonly HTMLElement[]>
): readonly HTMLElement[] => {
  let lowest = cache.get(element);

  if (!lowest) {
    const inner = element.querySelectorAll<HTMLElement>(INK_BLOCK_SELECTOR);

    lowest =
      inner.length === 0
        ? [element]
        : [...inner].filter(
            (child) => !child.querySelector(INK_BLOCK_SELECTOR)
          );
    cache.set(element, lowest);
  }

  return lowest;
};

/**
 * Pure attribute scan collecting node keys inside mounted/unmounted DOM trees
 * with zero layout reads (`getBoundingClientRect`).
 */
const collectElementKeys = (
  view: Editor,
  elements: readonly Element[]
): ReadonlySet<NodeKey> => {
  const keys = new Set<NodeKey>();

  for (const el of elements) {
    const ownKey = readInkDomNodeKey(view, el);

    if (ownKey) keys.add(ownKey);

    for (const child of el.querySelectorAll(
      '[data-editor-node="element"],[data-editor-node-key],[data-editor-virtualized-item-key]'
    )) {
      const childKey = readInkDomNodeKey(view, child);

      if (childKey) keys.add(childKey);
    }
  }

  return keys;
};

const readElementBoxes = (
  element: HTMLElement,
  origin: InkLayerOrigin,
  boxCache?: Map<Element, InkElementBoxes>
): InkElementBoxes => {
  const cached = boxCache?.get(element);

  if (cached) return cached;

  const rect = element.getBoundingClientRect();
  const border = inkBoxIn(rect, origin);
  const scaleX =
    element.offsetWidth > 0 && border.width > 0
      ? border.width / element.offsetWidth
      : 1;
  const scaleY =
    element.offsetHeight > 0 && border.height > 0
      ? border.height / element.offsetHeight
      : 1;
  const useClientBox =
    element.clientWidth > 0 ||
    element.clientHeight > 0 ||
    element.offsetWidth > 0 ||
    element.offsetHeight > 0;
  const client: InkBox = useClientBox
    ? {
        height: element.clientHeight * scaleY,
        left: border.left + element.clientLeft * scaleX,
        top: border.top + element.clientTop * scaleY,
        width: element.clientWidth * scaleX,
      }
    : border;
  const boxes: InkElementBoxes = { border, client, scaleX, scaleY };

  boxCache?.set(element, boxes);

  return boxes;
};

const intersectClipAncestors = (
  ancestors: readonly InkClipAncestor[],
  origin: InkLayerOrigin,
  boxCache?: Map<Element, InkElementBoxes>
): InkClipRect | undefined => {
  if (ancestors.length === 0) return undefined;

  let left = Number.NEGATIVE_INFINITY;
  let right = Number.POSITIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  let bottom = Number.POSITIVE_INFINITY;

  for (const { clipsX, clipsY, element } of ancestors) {
    const { client } = readElementBoxes(element, origin, boxCache);

    if (clipsX) {
      left = Math.max(left, client.left);
      right = Math.min(right, client.left + client.width);
    }
    if (clipsY) {
      top = Math.max(top, client.top);
      bottom = Math.min(bottom, client.top + client.height);
    }
  }

  if (
    !Number.isFinite(left) &&
    !Number.isFinite(right) &&
    !Number.isFinite(top) &&
    !Number.isFinite(bottom)
  ) {
    return undefined;
  }

  return { bottom, left, right, top };
};

const sameEdge = (a: number, b: number) => a === b || Math.abs(a - b) <= 0.01;

const sameClipRect = (
  a: InkClipRect | undefined,
  b: InkClipRect | undefined
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    sameEdge(a.left, b.left) &&
    sameEdge(a.right, b.right) &&
    sameEdge(a.top, b.top) &&
    sameEdge(a.bottom, b.bottom));

export const resolvePinChain = (
  element: Element,
  editable: HTMLElement | null
): InkPinChain => {
  const view = getOwnerWindow(element);
  let host: HTMLElement | undefined;
  const clipAncestors: InkClipAncestor[] = [];
  const inkBoxEl = element.matches('[data-ink-box]')
    ? isHTMLElementNode(element, view)
      ? element
      : null
    : element.querySelector<HTMLElement>('[data-ink-box]');
  const voidTarget =
    inkBoxEl ??
    (element.getAttribute('data-editor-void') === 'true' &&
    isHTMLElementNode(element, view)
      ? element
      : null);
  const innerText = voidTarget
    ? null
    : element.querySelector('[data-editor-node="text"]');
  const textStart =
    innerText?.parentElement &&
    element.contains(innerText.parentElement) &&
    innerText.parentElement.closest('[data-editor-inline]') === null
      ? innerText.parentElement
      : null;
  const startNode: HTMLElement | null =
    voidTarget ??
    textStart ??
    (isHTMLElementNode(element, view) ? element : element.parentElement);

  let node: HTMLElement | null = startNode;

  while (node && node !== editable) {
    const style = view?.getComputedStyle?.(node) ?? null;

    // Skip inline leaves/descendants inside a block so inline `overflow: hidden`
    // badges never clip the whole paragraph, while keeping block-level wrappers.
    if (
      node !== voidTarget &&
      node !== element &&
      element.contains(node) &&
      (node.closest('[data-editor-inline]') !== null ||
        node.getAttribute('data-editor-node') === 'text' ||
        (style?.display.startsWith('inline') ?? false))
    ) {
      node = node.parentElement;
      continue;
    }

    // Void marks anchor around their [data-ink-box] (or void element) border box,
    // so that element's own overflow clips its children, never marks drawn over it.
    const axes = clipsCssAxes(style, node);
    const clipsX = node !== voidTarget && axes.x;
    const clipsY = node !== voidTarget && axes.y;
    const stickyOrFixed = Boolean(
      style && STICKY_OR_FIXED.test(style.position)
    );

    if (clipsX || clipsY) {
      clipAncestors.push({ clipsX, clipsY, element: node });
      host ??= node;
    } else if (stickyOrFixed) {
      host ??= node;
    }

    if (style?.position === 'fixed') {
      let containing: HTMLElement | null = node.parentElement;

      while (containing && containing !== editable) {
        const containingStyle = view?.getComputedStyle?.(containing);
        if (isCssContainingBlock(containingStyle)) break;
        containing = containing.parentElement;
      }
      if (!containing || containing === editable) break;
      node = containing;
      continue;
    }

    node = node.parentElement;
  }

  return { clipAncestors, host };
};

export const clipCandidateBox = (
  element: Element,
  box: InkBox,
  origin: InkLayerOrigin,
  editable: HTMLElement | null,
  boxCache?: Map<Element, InkElementBoxes>
): InkBox | null => {
  if (box.width <= 0 || box.height <= 0) return null;

  const { clipAncestors } = resolvePinChain(element, editable);
  const clip = intersectClipAncestors(clipAncestors, origin, boxCache);

  if (!clip) return box;

  const left = Math.max(box.left, clip.left);
  const top = Math.max(box.top, clip.top);
  const right = Math.min(box.left + box.width, clip.right);
  const bottom = Math.min(box.top + box.height, clip.bottom);

  if (right <= left || bottom <= top) return null;

  return { height: bottom - top, left, top, width: right - left };
};

export const intersectPinChains = (
  chains: readonly InkPinChain[]
): InkPinChain => {
  if (chains.length === 0) return { clipAncestors: [], host: undefined };
  if (chains.length === 1) return chains[0];

  const [first, ...rest] = chains;
  const restMaps = rest.map(
    (chain) => new Map(chain.clipAncestors.map((item) => [item.element, item]))
  );
  const commonClips: InkClipAncestor[] = [];

  for (const item of first.clipAncestors) {
    let { clipsX } = item;
    let { clipsY } = item;
    let shared = true;

    for (const map of restMaps) {
      const other = map.get(item.element);

      if (!other) {
        shared = false;
        break;
      }
      clipsX &&= other.clipsX;
      clipsY &&= other.clipsY;
    }
    if (shared && (clipsX || clipsY)) {
      commonClips.push({ clipsX, clipsY, element: item.element });
    }
  }

  const sameHost =
    first.host !== undefined &&
    rest.every((chain) => chain.host === first.host);

  return {
    clipAncestors: commonClips,
    host: sameHost ? first.host : commonClips[0]?.element,
  };
};

export const createScrollPin = (
  host: HTMLElement,
  clipAncestors: readonly InkClipAncestor[],
  origin: InkLayerOrigin,
  boxCache?: Map<Element, InkElementBoxes>
): InkScrollPin => {
  const { border } = readElementBoxes(host, origin, boxCache);

  return {
    at: { left: border.left, top: border.top },
    clipAncestors,
    element: host,
    scrollLeft: host.scrollLeft,
    scrollTop: host.scrollTop,
  };
};

const followScrollPin = (
  pin: InkScrollPin,
  origin: InkLayerOrigin,
  boxCache: Map<Element, InkElementBoxes>
): Readonly<{
  clip: InkClipRect | undefined;
  dx: number;
  dy: number;
}> => {
  const { border, scaleX, scaleY } = readElementBoxes(
    pin.element,
    origin,
    boxCache
  );

  return {
    clip: intersectClipAncestors(pin.clipAncestors, origin, boxCache),
    dx:
      border.left -
      pin.at.left -
      (pin.element.scrollLeft - pin.scrollLeft) * scaleX,
    dy:
      border.top -
      pin.at.top -
      (pin.element.scrollTop - pin.scrollTop) * scaleY,
  };
};

const localBoundsOf = (
  mark: InkMark,
  strokes?: ReadonlyArray<readonly InkSample[]>
): InkClipRect | undefined => {
  const b = boundsOfPolylines(strokes ?? [mark.samples], mark.brush.size / 2);
  return b
    ? { bottom: b.maxY, left: b.minX, right: b.maxX, top: b.minY }
    : undefined;
};

const outsideClip = (
  bounds: InkClipRect,
  clip: InkClipRect,
  dx: number,
  dy: number
) =>
  clip.right <= clip.left ||
  clip.bottom <= clip.top ||
  bounds.right + dx <= clip.left ||
  bounds.left + dx >= clip.right ||
  bounds.bottom + dy <= clip.top ||
  bounds.top + dy >= clip.bottom;

export const clipPlacedCandidate = (
  mark: InkMark,
  candidate: InkPlacement,
  clipAncestors: readonly InkClipAncestor[],
  origin: InkLayerOrigin,
  boxCache: Map<Element, InkElementBoxes>
): Readonly<{
  clip: InkClipRect | undefined;
  localBounds: InkClipRect | undefined;
  placement: InkPlacement;
}> => {
  if (!candidate || clipAncestors.length === 0) {
    return { clip: undefined, localBounds: undefined, placement: candidate };
  }

  const clip = intersectClipAncestors(clipAncestors, origin, boxCache);

  if (!clip) {
    return { clip: undefined, localBounds: undefined, placement: candidate };
  }

  const localBounds = localBoundsOf(mark, candidate.strokes);
  return localBounds &&
    outsideClip(localBounds, clip, candidate.dx, candidate.dy)
    ? { clip: undefined, localBounds: undefined, placement: null }
    : { clip, localBounds, placement: candidate };
};

export type InkPlacedItem = Readonly<{
  clip?: InkClipRect;
  digitized?: boolean;
  drifted?: true;
  dx: number;
  dy: number;
  localBounds?: InkClipRect;
  mark: InkMark;
  pin?: InkScrollPin;
  sourceStrokes?: ReadonlyArray<readonly InkSample[]>;
  strokes?: ReadonlyArray<readonly InkSample[]>;
  wrapSplit?: true;
}>;

export const followPlacedInk = <T extends InkPlacedItem>(
  ink: readonly T[],
  editable: HTMLElement,
  contentOrigin: InkLayerOrigin,
  origin: InkLayerOrigin,
  editableTop: number,
  editableLeft: number
): readonly T[] => {
  const unpinnedMove = {
    left: editableLeft - editable.scrollLeft - contentOrigin.left,
    top: editableTop - contentOrigin.top,
  };
  const pinBoxes = new Map<Element, InkElementBoxes>();
  const movedPins = new Map<InkScrollPin, ReturnType<typeof followScrollPin>>();
  let changed = false;
  const next: T[] = [];

  for (const each of ink) {
    if (!each.pin) {
      if (unpinnedMove.left !== 0 || unpinnedMove.top !== 0) {
        changed = true;
        next.push({
          ...each,
          dx: each.dx + unpinnedMove.left,
          dy: each.dy + unpinnedMove.top,
        });
      } else {
        next.push(each);
      }
      continue;
    }
    if (!each.pin.element.isConnected) {
      changed = true;
      continue;
    }

    let moved = movedPins.get(each.pin);

    if (!moved) {
      moved = followScrollPin(each.pin, origin, pinBoxes);
      movedPins.set(each.pin, moved);
    }

    const nextDx = each.dx + moved.dx;
    const nextDy = each.dy + moved.dy;
    const nextClip = moved.clip;

    if (nextClip) {
      const bounds = each.localBounds ?? localBoundsOf(each.mark, each.strokes);
      if (bounds && outsideClip(bounds, nextClip, nextDx, nextDy)) {
        changed = true;
        continue;
      }
    }

    if (
      moved.dx !== 0 ||
      moved.dy !== 0 ||
      !sameClipRect(each.clip, nextClip)
    ) {
      changed = true;
      next.push({
        ...each,
        clip: nextClip,
        dx: nextDx,
        dy: nextDy,
      });
    } else {
      next.push(each);
    }
  }

  return changed ? next : ink;
};

const MARGIN_CONTAINER_SELECTOR = '[data-slot="column"], td, th';

export const marginBoundsOf = (
  anchors: readonly Element[],
  editable: HTMLElement,
  origin: InkLayerOrigin,
  layerWidth: number,
  boxCache: Map<Element, InkElementBoxes>
): Readonly<{ left: number; right: number }> => {
  if (anchors.length === 0) return { left: 0, right: layerWidth };

  let shared: HTMLElement | null = null;

  for (const anchor of anchors) {
    const container = anchor.closest<HTMLElement>(MARGIN_CONTAINER_SELECTOR);

    if (!container || container === editable || !editable.contains(container)) {
      return { left: 0, right: layerWidth };
    }
    if (shared === null) shared = container;
    else if (shared !== container) return { left: 0, right: layerWidth };
  }

  if (!shared) return { left: 0, right: layerWidth };

  const { client } = readElementBoxes(shared, origin, boxCache);

  return client.width > 0
    ? {
        left: Math.max(0, client.left),
        right: Math.min(layerWidth, client.left + client.width),
      }
    : { left: 0, right: layerWidth };
};

export const containerOwnsMarkedBlock = (
  target: Element,
  markedKeys: Set<NodeKey>,
  byBlock: ReadonlyMap<string, readonly InkMark[]>,
  view: Editor
): boolean => {
  for (const key of markedKeys) {
    const el = resolveInkDOMNode(view, key);

    if (el && (el === target || target.contains(el) || el.contains(target))) {
      return true;
    }
  }

  const enclosingKey = readInkDomNodeKey(
    view,
    target.closest('[data-editor-node-key],[data-editor-node="element"]')
  );

  if (enclosingKey) {
    const id = idOf(nodeOf(view, enclosingKey));

    if (id !== undefined && byBlock.has(id)) {
      markedKeys.add(enclosingKey);

      return true;
    }
  }

  for (const blockId of byBlock.keys()) {
    const hit = findBlockById(view, blockId);

    if (!hit) continue;

    const el = resolveInkDOMNode(view, hit.key, hit.path);

    if (el && (el === target || target.contains(el) || el.contains(target))) {
      markedKeys.add(hit.key);

      return true;
    }
  }

  return false;
};

const directChildOf = (el: Element, root: Element): Element | null => {
  let cur: Element | null = el;

  while (cur && cur.parentElement !== root) cur = cur.parentElement;

  return cur;
};

const precedesOrEqualsInRoot = (
  el: Element,
  target: Element,
  root: Element
): boolean => {
  const elTop = directChildOf(el, root);
  const targetTop = directChildOf(target, root);

  if (!elTop || !targetTop) return false;
  if (elTop === targetTop) return true;

  for (let cur = elTop.nextElementSibling; cur; cur = cur.nextElementSibling) {
    if (cur === targetTop) return true;
  }

  return false;
};

export {
  pageGutterBandsOf,
  splitSamplesAroundGutters,
} from './inkPaginationClip.internal';

export const touchedMarksOnMount = (
  touched: readonly Element[],
  markedKeys: Set<NodeKey>,
  byBlock: ReadonlyMap<string, readonly InkMark[]>,
  held: Map<string, Readonly<{ firstKey: NodeKey }>>,
  lowestOf: WeakMap<Element, readonly HTMLElement[]>,
  view: Editor,
  editable?: Element
): boolean => {
  let affects = false;

  for (const key of collectElementKeys(view, touched)) {
    if (markedKeys.has(key)) {
      affects = true;
    } else {
      const id = idOf(nodeOf(view, key));

      if (id !== undefined && byBlock.has(id)) {
        markedKeys.add(key);
        affects = true;
      }
    }
  }

  if (!affects && held.size > 0) {
    const mountedHeld: Element[] = [];

    for (const [id, kept] of held) {
      const el = resolveInkDOMNode(view, kept.firstKey);

      if (!el?.isConnected) {
        held.delete(id);
        affects = true;
      } else {
        mountedHeld.push(el);
      }
    }
    if (!affects && mountedHeld.length > 0 && editable) {
      for (const el of touched) {
        if (!el.isConnected) continue;
        if (
          mountedHeld.some((target) =>
            precedesOrEqualsInRoot(el, target, editable)
          )
        ) {
          affects = true;
          break;
        }
      }
    }
  }

  if (affects) {
    for (const el of touched) lowestOf.delete(el);
    for (const [id, kept] of held) {
      if (!resolveInkDOMNode(view, kept.firstKey)?.isConnected) {
        held.delete(id);
      }
    }
  }

  return affects;
};
