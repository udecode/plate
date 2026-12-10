import type { NodeKey } from '../../../facade';
import type { InkMark, InkSample } from '../../../features/ink/lib';
import {
  type InkBox,
  type InkPlacement,
  placedPolylinesOf,
} from '../../../features/ink/lib/inkMatch.internal';
import { idOf } from '../../../features/ink/lib/inkPlaces.internal';
import type { Editor } from '../../core';
import { type InkLayerOrigin, inkBoxIn, inkBoxOf } from './inkMeasure.internal';

export type InkClipRect = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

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

type Point2D = Readonly<{ x: number; y: number }>;

const OVERFLOW_CLIPS = /auto|clip|hidden|scroll/;
const STICKY_OR_FIXED = /sticky|fixed/;
const LOWEST_ELEMENT = '[data-editor-node="element"]:not([data-editor-inline])';
const AUTO = new Set(['', 'auto']);

const FIXED_CONTAIN = /layout|paint|strict|content/;
const FIXED_WILL_CHANGE = /transform|perspective|filter/;

const createsFixedContainingBlock = (style: CSSStyleDeclaration): boolean =>
  (style.transform !== '' && style.transform !== 'none') ||
  (style.perspective !== '' && style.perspective !== 'none') ||
  (style.filter !== '' && style.filter !== 'none') ||
  (style.backdropFilter !== '' && style.backdropFilter !== 'none') ||
  FIXED_CONTAIN.test(style.contain) ||
  FIXED_WILL_CHANGE.test(style.willChange);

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
    const inner = element.querySelectorAll<HTMLElement>(LOWEST_ELEMENT);

    lowest =
      inner.length === 0
        ? [element]
        : [...inner].filter((child) => !child.querySelector(LOWEST_ELEMENT));
    cache.set(element, lowest);
  }

  return lowest;
};

/**
 * Pure attribute scan collecting node keys inside mounted/unmounted DOM trees
 * with zero layout reads (`getBoundingClientRect`).
 */
const collectElementKeys = (
  elements: readonly Element[]
): ReadonlySet<NodeKey> => {
  const keys = new Set<NodeKey>();

  for (const el of elements) {
    const ownKey =
      el.getAttribute('data-editor-node-key') ??
      el.getAttribute('data-editor-virtualized-item-key');

    if (ownKey) keys.add(ownKey as NodeKey);

    for (const child of el.querySelectorAll(
      '[data-editor-node-key],[data-editor-virtualized-item-key]'
    )) {
      const childKey =
        child.getAttribute('data-editor-node-key') ??
        child.getAttribute('data-editor-virtualized-item-key');

      if (childKey) keys.add(childKey as NodeKey);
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
  let host: HTMLElement | undefined;
  const clipAncestors: InkClipAncestor[] = [];
  const inkBoxEl = element.querySelector<HTMLElement>('[data-ink-box]');
  const innerText = inkBoxEl
    ? null
    : element.querySelector('[data-editor-node="text"]');
  const textStart =
    innerText?.parentElement &&
    element.contains(innerText.parentElement) &&
    innerText.parentElement.closest('[data-editor-inline]') === null
      ? innerText.parentElement
      : null;
  const startNode =
    inkBoxEl ??
    textStart ??
    (element instanceof HTMLElement ? element : element.parentElement);

  let node: HTMLElement | null = startNode;

  while (node && node !== editable) {
    const style = getComputedStyle(node);

    // Skip inline leaves/descendants inside a block so inline `overflow: hidden`
    // badges never clip the whole paragraph, while keeping block-level wrappers.
    if (
      node !== element &&
      element.contains(node) &&
      (node.closest('[data-editor-inline]') !== null ||
        node.getAttribute('data-editor-node') === 'text' ||
        style.display.startsWith('inline'))
    ) {
      node = node.parentElement;
      continue;
    }

    const clipsX = OVERFLOW_CLIPS.test(style.overflowX);
    const clipsY = OVERFLOW_CLIPS.test(style.overflowY);
    const stickyOrFixed = STICKY_OR_FIXED.test(style.position);

    if (clipsX || clipsY) {
      clipAncestors.push({ clipsX, clipsY, element: node });
      host ??= node;
    } else if (stickyOrFixed) {
      host ??= node;
    }

    if (style.position === 'fixed') {
      let containing: HTMLElement | null = node.parentElement;

      while (containing && containing !== editable) {
        if (createsFixedContainingBlock(getComputedStyle(containing))) break;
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

const polylinesBounds = (
  polylines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  radius: number
): InkClipRect | null => {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const points of polylines) {
    for (const [x, y] of points) {
      left = Math.min(left, x - radius);
      right = Math.max(right, x + radius);
      top = Math.min(top, y - radius);
      bottom = Math.max(bottom, y + radius);
    }
  }

  return Number.isFinite(left) ? { bottom, left, right, top } : null;
};

const isFullyOutsideClip = (bounds: InkClipRect, clip: InkClipRect): boolean =>
  clip.right <= clip.left ||
  clip.bottom <= clip.top ||
  bounds.right <= clip.left ||
  bounds.left >= clip.right ||
  bounds.bottom <= clip.top ||
  bounds.top >= clip.bottom;

export const pointInClipRect = (
  x: number,
  y: number,
  clip: InkClipRect
): boolean =>
  x >= clip.left && x <= clip.right && y >= clip.top && y <= clip.bottom;

/** Liang-Barsky clip of segment `(a, b)` against an axis-aligned clip rect. */
export const clipSegmentToRect = (
  a: Point2D,
  b: Point2D,
  clip: InkClipRect
): readonly [Point2D, Point2D] | null => {
  if (clip.right <= clip.left || clip.bottom <= clip.top) return null;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const edges: ReadonlyArray<readonly [p: number, q: number]> = [
    [-dx, a.x - clip.left],
    [dx, clip.right - a.x],
    [-dy, a.y - clip.top],
    [dy, clip.bottom - a.y],
  ];

  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }

    const r = q / p;

    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }

  return [
    { x: a.x + dx * t0, y: a.y + dy * t0 },
    { x: a.x + dx * t1, y: a.y + dy * t1 },
  ];
};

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

  const localBounds =
    polylinesBounds(
      placedPolylinesOf(mark, { ...candidate, dx: 0, dy: 0 }),
      mark.brush.size / 2
    ) ?? undefined;

  if (!localBounds) {
    return { clip, localBounds: undefined, placement: candidate };
  }

  const placedBounds: InkClipRect = {
    bottom: localBounds.bottom + candidate.dy,
    left: localBounds.left + candidate.dx,
    right: localBounds.right + candidate.dx,
    top: localBounds.top + candidate.dy,
  };

  return isFullyOutsideClip(placedBounds, clip)
    ? { clip: undefined, localBounds: undefined, placement: null }
    : { clip, localBounds, placement: candidate };
};

export type InkFollowItem = Readonly<{
  clip?: InkClipRect;
  digitized?: boolean;
  drifted?: true;
  dx: number;
  dy: number;
  localBounds?: InkClipRect;
  mark: InkMark;
  pin?: InkScrollPin;
  strokes?: ReadonlyArray<readonly InkSample[]>;
}>;

export const followPlacedInk = <T extends InkFollowItem>(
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
      const localBounds =
        each.localBounds ??
        polylinesBounds(
          placedPolylinesOf(each.mark, {
            dx: 0,
            dy: 0,
            strokes: each.strokes,
            type: 'ink',
          }),
          each.mark.brush.size / 2
        );

      if (
        localBounds &&
        isFullyOutsideClip(
          {
            bottom: localBounds.bottom + nextDy,
            left: localBounds.left + nextDx,
            right: localBounds.right + nextDx,
            top: localBounds.top + nextDy,
          },
          nextClip
        )
      ) {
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
    const el = view.api.dom.resolveDOMNode(key);

    if (el && (el === target || target.contains(el) || el.contains(target))) {
      return true;
    }
  }

  const enclosingKey = target
    .closest('[data-editor-node-key]')
    ?.getAttribute('data-editor-node-key') as NodeKey | null | undefined;

  if (enclosingKey) {
    const id = idOf(view.read.nodes.get(enclosingKey)?.[0]);

    if (id !== undefined && byBlock.has(id)) {
      markedKeys.add(enclosingKey);

      return true;
    }
  }

  for (const blockId of byBlock.keys()) {
    const hit = view.read((state) => state.nodes.byId(blockId));

    if (!hit) continue;

    const el = view.api.dom.resolveDOMNode(hit.key);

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

export type InkPageGutter = Readonly<{
  bottom: number;
  top: number;
}>;

/** Collect inter-page gutter bands in layer coordinates when `editable` sits inside a paged `PaginationSurface`. */
export const pageGutterBandsOf = (
  editable: HTMLElement,
  origin: InkLayerOrigin
): readonly InkPageGutter[] => {
  const shell = editable.closest(
    '[data-editor-pagination-shell="true"][data-editor-paged="true"]'
  );

  if (!shell) return [];

  const nodes = shell.querySelectorAll('[data-editor-page-gutter]');

  if (nodes.length === 0) return [];

  const bands: InkPageGutter[] = [];

  for (const node of nodes) {
    const box = inkBoxOf(node, origin);

    if (box.height > 0) {
      bands.push({ bottom: box.top + box.height, top: box.top });
    }
  }

  bands.sort((a, b) => a.top - b.top);

  return bands;
};

const lerpSample = (a: InkSample, b: InkSample, t: number): InkSample => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
  a[3] + (b[3] - a[3]) * t,
];

const insideAnyGutter = (
  y: number,
  gutters: readonly InkPageGutter[]
): boolean => gutters.some((g) => y >= g.top && y <= g.bottom);

/**
 * Split one placed stroke polyline around inter-page gutters so strokes
 * spanning a page break stay clean on each page instead of crossing the gap.
 * Returns `null` when the stroke never touches any gutter.
 */
export const splitSamplesAroundGutters = (
  samples: readonly InkSample[],
  dy: number,
  gutters: readonly InkPageGutter[]
): ReadonlyArray<readonly InkSample[]> | null => {
  if (samples.length === 0 || gutters.length === 0) return null;

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [, y] of samples) {
    const ly = y + dy;

    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
  }

  const overlaps = gutters.some((g) => maxY >= g.top && minY <= g.bottom);

  if (!overlaps) return null;
  if (samples.length === 1) {
    return insideAnyGutter(samples[0][1] + dy, gutters) ? [] : [samples];
  }

  const out: InkSample[][] = [];
  let current: InkSample[] = [];
  const flush = () => {
    if (current.length >= 2) out.push(current);
    current = [];
  };

  for (let i = 0; i < samples.length - 1; i += 1) {
    const a = samples[i];
    const b = samples[i + 1];
    const ya = a[1] + dy;
    const yb = b[1] + dy;
    const delta = yb - ya;

    if (Math.abs(delta) < 1e-6) {
      if (insideAnyGutter(ya, gutters)) {
        flush();
      } else {
        if (current.length === 0) current.push(a);
        current.push(b);
      }
      continue;
    }

    const forbidden: Array<readonly [number, number]> = [];

    for (const g of gutters) {
      const u1 = (g.top - ya) / delta;
      const u2 = (g.bottom - ya) / delta;
      const lo = Math.max(0, Math.min(u1, u2));
      const hi = Math.min(1, Math.max(u1, u2));

      if (hi > lo) forbidden.push([lo, hi]);
    }
    forbidden.sort((x, y) => x[0] - y[0]);

    let cursor = 0;
    const visible: Array<readonly [number, number]> = [];

    for (const [lo, hi] of forbidden) {
      if (lo > cursor) visible.push([cursor, lo]);
      if (hi > cursor) cursor = hi;
    }
    if (cursor < 1) visible.push([cursor, 1]);

    if (visible.length === 0) {
      flush();
      continue;
    }

    for (const [uStart, uEnd] of visible) {
      if (uStart > 0) flush();
      if (current.length === 0) {
        current.push(uStart === 0 ? a : lerpSample(a, b, uStart));
      }
      current.push(uEnd === 1 ? b : lerpSample(a, b, uEnd));
      if (uEnd < 1) flush();
    }
  }
  flush();

  return out;
};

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

  for (const key of collectElementKeys(touched)) {
    if (markedKeys.has(key)) {
      affects = true;
    } else {
      const id = idOf(view.read.nodes.get(key)?.[0]);

      if (id !== undefined && byBlock.has(id)) {
        markedKeys.add(key);
        affects = true;
      }
    }
  }

  if (!affects && held.size > 0) {
    const mountedHeld: Element[] = [];

    for (const [id, kept] of held) {
      const el = view.api.dom.resolveDOMNode(kept.firstKey);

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
      if (!view.api.dom.resolveDOMNode(kept.firstKey)?.isConnected) {
        held.delete(id);
      }
    }
  }

  return affects;
};
