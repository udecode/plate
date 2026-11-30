import { getFlatTreeParentElement } from '../utils/dom';
import { createViewportRect, type ViewportRect } from './dom-geometry';

const DRAG_AUTOSCROLL_EDGE_SIZE = 48;
const DRAG_AUTOSCROLL_BASE_FRAME_MS = 1000 / 60;
const DRAG_AUTOSCROLL_MAX_SPEED = 28 * 60;
const DRAG_AUTOSCROLL_MAX_DT_MS = 64;
const DRAG_AUTOSCROLL_RESET_MS = 200;

type DragAutoScrollState = Readonly<{
  direction: -1 | 1;
  lastTime: number;
  remainder: number;
}>;

const DRAG_AUTOSCROLL_STATE = new WeakMap<Element, DragAutoScrollState>();
const SCROLLABLE_OVERFLOW_PATTERN = /(auto|scroll|overlay)/;
const CLIPPING_OVERFLOW_PATTERN = /^(auto|clip|hidden|overlay|scroll)$/;
const POSITIONED_PATTERN = /^(absolute|fixed|relative|sticky)$/;
const CONTAINING_CONTAIN_PATTERN = /\b(content|layout|paint|strict)\b/;
const CONTAINING_WILL_CHANGE_PATTERN = /\b(filter|perspective|transform)\b/;

const clampDragAutoScrollCoordinate = (
  value: number,
  min: number,
  max: number
) => Math.min(Math.max(value, min), Math.max(min, max - 1));

const canScrollY = (element: Element) => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const overflowY = style?.overflowY ?? '';

  return (
    SCROLLABLE_OVERFLOW_PATTERN.test(overflowY) &&
    element.scrollHeight > element.clientHeight
  );
};

const isSet = (value: string | undefined) => !!value && value !== 'none';

// CSS makes a box with any of these the containing block of its fixed and
// absolute descendants.
const isContainingBlock = (style: CSSStyleDeclaration) =>
  isSet(style.transform) ||
  isSet(style.perspective) ||
  isSet(style.filter) ||
  isSet(style.getPropertyValue('backdrop-filter')) ||
  CONTAINING_CONTAIN_PATTERN.test(style.contain ?? '') ||
  CONTAINING_WILL_CHANGE_PATTERN.test(style.willChange ?? '');

const clipsAxes = (style: CSSStyleDeclaration) => {
  const clips = style.display !== 'contents' && style.display !== 'inline';

  return {
    x: clips && CLIPPING_OVERFLOW_PATTERN.test(style.overflowX),
    y: clips && CLIPPING_OVERFLOW_PATTERN.test(style.overflowY),
  };
};

type ClipBox = Readonly<{
  clientHeight: number;
  clientLeft: number;
  clientTop: number;
  clientWidth: number;
  element: Element;
  offsetHeight: number | undefined;
  offsetWidth: number | undefined;
  x: boolean;
  y: boolean;
}>;

type VisitedBox = Readonly<{ element: Element; parent: Element | null }>;

export type ClipChain = Readonly<{
  boxes: readonly ClipBox[];
  element: Element;
  visited: readonly VisitedBox[];
}>;

const readClipBox = (
  element: Element,
  axes: { x: boolean; y: boolean }
): ClipBox => {
  const { offsetHeight, offsetWidth } = element as Partial<HTMLElement>;

  return {
    clientHeight: element.clientHeight,
    clientLeft: element.clientLeft,
    clientTop: element.clientTop,
    clientWidth: element.clientWidth,
    element,
    offsetHeight,
    offsetWidth,
    ...axes,
  };
};

export const walkClipChain = (
  element: Element,
  { self = false }: { self?: boolean } = {}
): ClipChain | null => {
  const document = element.ownerDocument;
  const view = document.defaultView;

  if (!view) return null;

  const boxes: ClipBox[] = [];
  const ownStyle = view.getComputedStyle(element);
  let { position } = ownStyle;
  let parent = getFlatTreeParentElement(element);
  const visited: VisitedBox[] = [{ element, parent }];

  if (self) {
    const axes = clipsAxes(ownStyle);

    if (axes.x || axes.y) boxes.push(readClipBox(element, axes));
  }

  while (
    parent &&
    parent !== document.body &&
    parent !== document.documentElement
  ) {
    const next = getFlatTreeParentElement(parent);
    const style = view.getComputedStyle(parent);

    const escapes =
      (position === 'fixed' ||
        (position === 'absolute' &&
          !POSITIONED_PATTERN.test(style.position))) &&
      !isContainingBlock(style);

    visited.push({ element: parent, parent: next });
    if (!escapes) {
      const axes = clipsAxes(style);

      if (axes.x || axes.y) boxes.push(readClipBox(parent, axes));
      ({ position } = style);
    }
    parent = next;
  }

  return { boxes, element, visited };
};

export const intersectClipChain = (
  chain: ClipChain,
  rect: Readonly<Pick<ViewportRect, 'bottom' | 'left' | 'right' | 'top'>>
): ViewportRect | null => {
  const { clientHeight, clientWidth } =
    chain.element.ownerDocument.documentElement;
  let left = Math.max(rect.left, 0);
  let top = Math.max(rect.top, 0);
  let right = Math.min(rect.right, clientWidth);
  let bottom = Math.min(rect.bottom, clientHeight);

  for (const box of chain.boxes) {
    const clip = box.element.getBoundingClientRect();
    const scaleX = box.offsetWidth ? clip.width / box.offsetWidth : 1;
    const scaleY = box.offsetHeight ? clip.height / box.offsetHeight : 1;

    if (box.x) {
      const clipLeft = clip.left + box.clientLeft * scaleX;

      left = Math.max(left, clipLeft);
      right = Math.min(right, clipLeft + box.clientWidth * scaleX);
    }
    if (box.y) {
      const clipTop = clip.top + box.clientTop * scaleY;

      top = Math.max(top, clipTop);
      bottom = Math.min(bottom, clipTop + box.clientHeight * scaleY);
    }
  }

  return right > left && bottom > top
    ? createViewportRect(left, top, right, bottom)
    : null;
};

export const getVisibleRect = (element: Element): ViewportRect | null => {
  const chain = walkClipChain(element);

  return chain
    ? intersectClipChain(chain, element.getBoundingClientRect())
    : null;
};

const getDragAutoScrollSpec = (clientY: number, box: ViewportRect) => {
  const edgeSize = Math.min(DRAG_AUTOSCROLL_EDGE_SIZE, box.height / 2);
  const topDistance = clientY - box.top;
  const bottomDistance = box.bottom - clientY;

  if (topDistance < edgeSize) {
    return {
      direction: -1 as const,
      intensity: 1 - Math.max(0, topDistance) / edgeSize,
    };
  }

  if (bottomDistance < edgeSize) {
    return {
      direction: 1 as const,
      intensity: 1 - Math.max(0, bottomDistance) / edgeSize,
    };
  }

  return null;
};

const computeDragAutoScrollStep = (
  element: Element,
  direction: -1 | 1,
  intensity: number,
  now: number
) => {
  const previous = DRAG_AUTOSCROLL_STATE.get(element);
  const elapsed =
    previous && previous.direction === direction
      ? now - previous.lastTime
      : Number.POSITIVE_INFINITY;
  const isContinuous = elapsed > 0 && elapsed <= DRAG_AUTOSCROLL_RESET_MS;
  const dt = isContinuous
    ? Math.min(elapsed, DRAG_AUTOSCROLL_MAX_DT_MS)
    : DRAG_AUTOSCROLL_BASE_FRAME_MS;
  const carry = isContinuous && previous ? previous.remainder : 0;
  const exact =
    direction * intensity * DRAG_AUTOSCROLL_MAX_SPEED * (dt / 1000) + carry;
  const truncated = Math.trunc(exact);
  const delta = truncated === 0 ? direction : truncated;
  const remainder = truncated === 0 ? 0 : exact - truncated;

  return { delta, remainder };
};

type DragScroller = Readonly<{
  box: ViewportRect;
  element: Element;
  maxScrollTop: number;
  scrollBy: (delta: number) => void;
  scrollTop: () => number;
}>;

function* getDragScrollers(rootElement: HTMLElement): Generator<DragScroller> {
  for (
    let parent: Element | null = rootElement;
    parent;
    parent = getFlatTreeParentElement(parent)
  ) {
    if (!canScrollY(parent)) continue;

    const box = getVisibleRect(parent);

    if (!box) continue;

    const scroller = parent;

    yield {
      box,
      element: scroller,
      maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
      scrollBy: (delta) => {
        scroller.scrollTop += delta;
      },
      scrollTop: () => scroller.scrollTop,
    };
  }

  const document = rootElement.ownerDocument;
  const window = document.defaultView;
  const { scrollingElement } = document;

  if (
    !window ||
    !scrollingElement ||
    scrollingElement.scrollHeight <= scrollingElement.clientHeight
  ) {
    return;
  }

  const { clientHeight, clientWidth } = document.documentElement;

  yield {
    box: createViewportRect(0, 0, clientWidth, clientHeight),
    element: scrollingElement,
    maxScrollTop: scrollingElement.scrollHeight - scrollingElement.clientHeight,
    scrollBy: (delta) => window.scrollBy(0, delta),
    scrollTop: () => scrollingElement.scrollTop,
  };
}

export const getDragAutoScrollTarget = ({
  clientX,
  clientY,
  now,
  rootElement,
}: {
  clientX: number;
  clientY: number;
  now?: number;
  rootElement: HTMLElement;
}): null | {
  clientX: number;
  clientY: number;
  delta: number;
  scroll: () => number;
} => {
  const timelineNow = rootElement.ownerDocument.timeline?.currentTime;
  const timestamp =
    now ??
    (typeof timelineNow === 'number' && timelineNow > 0
      ? timelineNow
      : (rootElement.ownerDocument.defaultView?.performance?.now() ??
        Date.now()));

  for (const {
    box,
    element,
    maxScrollTop,
    scrollBy,
    scrollTop,
  } of getDragScrollers(rootElement)) {
    if (clientX < box.left || clientX > box.right) continue;

    const spec = getDragAutoScrollSpec(clientY, box);

    if (!spec) continue;

    const canMove =
      spec.direction < 0 ? scrollTop() > 0 : scrollTop() < maxScrollTop;

    if (!canMove) continue;

    const { delta, remainder } = computeDragAutoScrollStep(
      element,
      spec.direction,
      spec.intensity,
      timestamp
    );

    return {
      clientX: clampDragAutoScrollCoordinate(clientX, box.left, box.right),
      clientY: clampDragAutoScrollCoordinate(clientY, box.top, box.bottom),
      delta,
      scroll: () => {
        const previousScrollTop = scrollTop();

        scrollBy(delta);
        DRAG_AUTOSCROLL_STATE.set(element, {
          direction: spec.direction,
          lastTime: timestamp,
          remainder,
        });

        return scrollTop() - previousScrollTop;
      },
    };
  }

  return null;
};
