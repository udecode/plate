import type { NodeKey } from '../../../facade';
import type { InkMark, InkSample } from '../../../features/ink/lib';
import {
  type InkBox,
  type InkPlacement,
  placedPolylinesOf,
} from '../../../features/ink/lib/inkMatch.internal';
import { idOf } from '../../../features/ink/lib/inkPlaces.internal';
import type { Editor } from '../../core';
import { type InkLayerOrigin, inkBoxIn } from './inkMeasure.internal';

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

export const isVirtualizedEditable = (editable: HTMLElement): boolean =>
  editable.getAttribute('data-editor-virtualized') === 'true';

export const isVirtualizedSpacer = (
  element: Element,
  editable: HTMLElement
): boolean =>
  isVirtualizedEditable(editable) &&
  element.parentElement === editable &&
  !element.hasAttribute('data-editor-node') &&
  !element.hasAttribute('data-editor-virtualized-item-key') &&
  element.querySelector('[data-editor-node="element"]') === null;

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
  const useClientBox =
    element.clientWidth > 0 ||
    element.clientHeight > 0 ||
    element.offsetWidth > 0 ||
    element.offsetHeight > 0;
  const client: InkBox = useClientBox
    ? {
        height: element.clientHeight,
        left: border.left + element.clientLeft,
        top: border.top + element.clientTop,
        width: element.clientWidth,
      }
    : border;
  const boxes: InkElementBoxes = { border, client };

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
  editable: HTMLElement
): InkPinChain => {
  let host: HTMLElement | undefined;
  const clipAncestors: InkClipAncestor[] = [];
  const innerText = element.querySelector('[data-editor-node="text"]');
  const startNode =
    innerText?.parentElement && element.contains(innerText.parentElement)
      ? innerText.parentElement
      : element instanceof HTMLElement
        ? element
        : element.parentElement;

  for (
    let node: HTMLElement | null = startNode;
    node && node !== editable;
    node = node.parentElement
  ) {
    const style = getComputedStyle(node);

    // Skip inline leaves/spans inside a block so inline `overflow: hidden` badges
    // never clip the whole paragraph, while preserving block-level scroll wrappers
    // like `<pre>` inside a code block.
    if (
      node !== element &&
      element.contains(node) &&
      (node.hasAttribute('data-editor-inline') ||
        node.getAttribute('data-editor-node') === 'text' ||
        style.display.startsWith('inline'))
    ) {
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
  }

  return { clipAncestors, host };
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
  const { border } = readElementBoxes(pin.element, origin, boxCache);

  return {
    clip: intersectClipAncestors(pin.clipAncestors, origin, boxCache),
    dx: border.left - pin.at.left - (pin.element.scrollLeft - pin.scrollLeft),
    dy: border.top - pin.at.top - (pin.element.scrollTop - pin.scrollTop),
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

const clipPolyHalfPlane = (
  poly: readonly Point2D[],
  inside: (p: Point2D) => boolean,
  intersect: (a: Point2D, b: Point2D) => Point2D
): Point2D[] => {
  let prev = poly.at(-1);

  if (!prev) return [];

  const out: Point2D[] = [];
  let prevInside = inside(prev);

  for (const curr of poly) {
    const currInside = inside(curr);

    if (currInside) {
      if (!prevInside) out.push(intersect(prev, curr));
      out.push(curr);
    } else if (prevInside) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
    prevInside = currInside;
  }

  return out;
};

/** Sutherland-Hodgman clip of a polygon against an axis-aligned clip rect. */
export const clipPolygonToRect = (
  polygon: readonly Point2D[],
  clip: InkClipRect
): readonly Point2D[] => {
  if (
    polygon.length === 0 ||
    clip.right <= clip.left ||
    clip.bottom <= clip.top
  ) {
    return [];
  }

  let out: readonly Point2D[] = polygon;

  if (Number.isFinite(clip.left)) {
    const edge = clip.left;

    out = clipPolyHalfPlane(
      out,
      (p) => p.x >= edge,
      (a, b) => {
        const dx = b.x - a.x;
        const t = dx === 0 ? 0 : (edge - a.x) / dx;

        return { x: edge, y: a.y + (b.y - a.y) * t };
      }
    );
  }
  if (out.length > 0 && Number.isFinite(clip.right)) {
    const edge = clip.right;

    out = clipPolyHalfPlane(
      out,
      (p) => p.x <= edge,
      (a, b) => {
        const dx = b.x - a.x;
        const t = dx === 0 ? 0 : (edge - a.x) / dx;

        return { x: edge, y: a.y + (b.y - a.y) * t };
      }
    );
  }
  if (out.length > 0 && Number.isFinite(clip.top)) {
    const edge = clip.top;

    out = clipPolyHalfPlane(
      out,
      (p) => p.y >= edge,
      (a, b) => {
        const dy = b.y - a.y;
        const t = dy === 0 ? 0 : (edge - a.y) / dy;

        return { x: a.x + (b.x - a.x) * t, y: edge };
      }
    );
  }
  if (out.length > 0 && Number.isFinite(clip.bottom)) {
    const edge = clip.bottom;

    out = clipPolyHalfPlane(
      out,
      (p) => p.y <= edge,
      (a, b) => {
        const dy = b.y - a.y;
        const t = dy === 0 ? 0 : (edge - a.y) / dy;

        return { x: a.x + (b.x - a.x) * t, y: edge };
      }
    );
  }

  return out;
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
  if (!candidate || mark.margin || clipAncestors.length === 0) {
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
    const nextClip = each.mark.margin ? undefined : moved.clip;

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

  for (const key of collectElementKeys([target])) {
    const id = idOf(view.read.nodes.get(key)?.[0]);

    if (id !== undefined && byBlock.has(id)) {
      markedKeys.add(key);

      return true;
    }
  }

  return false;
};

export const touchedMarksOnMount = (
  touched: readonly Element[],
  markedKeys: Set<NodeKey>,
  byBlock: ReadonlyMap<string, readonly InkMark[]>,
  held: Map<string, Readonly<{ firstKey: NodeKey }>>,
  lowestOf: WeakMap<Element, readonly HTMLElement[]>,
  view: Editor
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
