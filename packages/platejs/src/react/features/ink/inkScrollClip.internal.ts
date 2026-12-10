import type { NodeKey } from '../../../facade';
import type { InkMark, InkSample } from '../../../features/ink/lib';
import {
  type InkBox,
  type InkPlacement,
  placedPolylinesOf,
} from '../../../features/ink/lib/inkMatch.internal';
import { idOf } from '../../../features/ink/lib/inkPlaces.internal';
import type { Editor } from '../../core';
import { type InkLayerOrigin, inkBoxOf } from './inkMeasure.internal';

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

export type InkScrollPin = Readonly<{
  at: InkLayerOrigin;
  clipAncestors: readonly InkClipAncestor[];
  element: HTMLElement;
  scrollLeft: number;
  scrollTop: number;
}>;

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

const intersectClipAncestors = (
  ancestors: readonly InkClipAncestor[],
  origin: InkLayerOrigin,
  boxCache?: Map<Element, InkBox>
): InkClipRect | undefined => {
  if (ancestors.length === 0) return undefined;

  let left = Number.NEGATIVE_INFINITY;
  let right = Number.POSITIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  let bottom = Number.POSITIVE_INFINITY;

  for (const { clipsX, clipsY, element } of ancestors) {
    let box = boxCache?.get(element);

    if (!box) {
      box = inkBoxOf(element, origin);
      boxCache?.set(element, box);
    }
    if (clipsX) {
      left = Math.max(left, box.left);
      right = Math.min(right, box.left + box.width);
    }
    if (clipsY) {
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.top + box.height);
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

const sameClipRect = (
  a: InkClipRect | undefined,
  b: InkClipRect | undefined
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    Math.abs(a.left - b.left) <= 0.01 &&
    Math.abs(a.right - b.right) <= 0.01 &&
    Math.abs(a.top - b.top) <= 0.01 &&
    Math.abs(a.bottom - b.bottom) <= 0.01);

export const resolvePinChain = (
  element: Element,
  editable: HTMLElement
): Readonly<{
  clipAncestors: readonly InkClipAncestor[];
  host: HTMLElement | undefined;
}> => {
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

export const createScrollPin = (
  host: HTMLElement,
  clipAncestors: readonly InkClipAncestor[],
  origin: InkLayerOrigin,
  boxCache?: Map<Element, InkBox>
): InkScrollPin => {
  let box = boxCache?.get(host);

  if (!box) {
    box = inkBoxOf(host, origin);
    boxCache?.set(host, box);
  }

  return {
    at: { left: box.left, top: box.top },
    clipAncestors,
    element: host,
    scrollLeft: host.scrollLeft,
    scrollTop: host.scrollTop,
  };
};

const followScrollPin = (
  pin: InkScrollPin,
  origin: InkLayerOrigin,
  boxCache: Map<Element, InkBox>
): Readonly<{
  clip: InkClipRect | undefined;
  dx: number;
  dy: number;
}> => {
  let now = boxCache.get(pin.element);

  if (!now) {
    now = inkBoxOf(pin.element, origin);
    boxCache.set(pin.element, now);
  }

  return {
    clip: intersectClipAncestors(pin.clipAncestors, origin, boxCache),
    dx: now.left - pin.at.left - (pin.element.scrollLeft - pin.scrollLeft),
    dy: now.top - pin.at.top - (pin.element.scrollTop - pin.scrollTop),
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
  a: Readonly<{ x: number; y: number }>,
  b: Readonly<{ x: number; y: number }>,
  clip: InkClipRect
):
  | readonly [
      Readonly<{ x: number; y: number }>,
      Readonly<{ x: number; y: number }>,
    ]
  | null => {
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
  boxCache: Map<Element, InkBox>
): Readonly<{ clip: InkClipRect | undefined; placement: InkPlacement }> => {
  if (!candidate || mark.margin || clipAncestors.length === 0) {
    return { clip: undefined, placement: candidate };
  }

  const clip = intersectClipAncestors(clipAncestors, origin, boxCache);

  if (!clip) return { clip: undefined, placement: candidate };

  const bounds = polylinesBounds(
    placedPolylinesOf(mark, candidate),
    mark.brush.size / 2
  );

  return bounds && isFullyOutsideClip(bounds, clip)
    ? { clip: undefined, placement: null }
    : { clip, placement: candidate };
};

export type InkFollowItem = Readonly<{
  clip?: InkClipRect;
  digitized?: boolean;
  drifted?: true;
  dx: number;
  dy: number;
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
  const pinBoxes = new Map<Element, InkBox>();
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
      const bounds = polylinesBounds(
        placedPolylinesOf(each.mark, {
          dx: nextDx,
          dy: nextDy,
          strokes: each.strokes,
          type: 'ink',
        }),
        each.mark.brush.size / 2
      );

      if (bounds && isFullyOutsideClip(bounds, nextClip)) {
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
