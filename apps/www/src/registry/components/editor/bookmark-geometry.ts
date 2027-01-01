import type { NodeKey } from 'platejs';
import { resolveDOMNode } from 'platejs/dom';
import { type Editor, readContainerFrame } from 'platejs/react';

export type BookmarkListItem = Readonly<{
  href: string;
  key: string;
  nodeKey: NodeKey;
  slug: string;
  text: string;
}>;

const CLIPPING_OVERFLOW_PATTERN = /(?:auto|scroll|hidden|clip)/;
const INDICATOR_TOP_OFFSET_PX = 3;
const INDICATOR_SIZE_PX = 20;
export const POPOVER_GAP_PX = 6;
const POPOVER_ESTIMATED_HEIGHT_PX = 48;
const POPOVER_EDGE_PADDING_PX = 8;

type ViewportBox = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

type MeasuredClipRect = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

export type MeasuredBookmarkIndicator = Readonly<{
  bottom: number;
  href: string;
  iconScale: number;
  indicatorTop: number;
  key: string;
  left: number;
  popoverAbove: boolean;
  slug: string;
  text: string;
  top: number;
}>;

export type MeasuredOverlayState = Readonly<{
  clip: MeasuredClipRect | null;
  indicators: readonly MeasuredBookmarkIndicator[];
  /** Rightmost x the popover may reach, or null before layout. */
  popoverRight: number | null;
}>;

export const EMPTY_OVERLAY_STATE: MeasuredOverlayState = {
  clip: null,
  indicators: [],
  popoverRight: null,
};

const isNear = (previous: number, next: number, tolerance = 0.5) =>
  Math.abs(previous - next) < tolerance;

const sameClip = (
  previous: MeasuredClipRect | null,
  next: MeasuredClipRect | null
) =>
  previous === next ||
  (previous !== null &&
    next !== null &&
    isNear(previous.left, next.left) &&
    isNear(previous.top, next.top) &&
    isNear(previous.width, next.width) &&
    isNear(previous.height, next.height));

const sameIndicator = (
  previous: MeasuredBookmarkIndicator,
  next: MeasuredBookmarkIndicator | undefined
) =>
  next !== undefined &&
  previous.key === next.key &&
  previous.slug === next.slug &&
  previous.text === next.text &&
  previous.popoverAbove === next.popoverAbove &&
  isNear(previous.top, next.top) &&
  isNear(previous.indicatorTop, next.indicatorTop) &&
  isNear(previous.iconScale, next.iconScale, 0.02) &&
  isNear(previous.bottom, next.bottom) &&
  isNear(previous.left, next.left);

export const sameMeasuredOverlayState = (
  previous: MeasuredOverlayState,
  next: MeasuredOverlayState
) =>
  (previous.popoverRight === next.popoverRight ||
    (previous.popoverRight !== null &&
      next.popoverRight !== null &&
      isNear(previous.popoverRight, next.popoverRight))) &&
  sameClip(previous.clip, next.clip) &&
  previous.indicators.length === next.indicators.length &&
  previous.indicators.every((indicator, index) =>
    sameIndicator(indicator, next.indicators[index])
  );

type ElementScale = Readonly<{ scaleX: number; scaleY: number }>;

const readElementScale = (element: HTMLElement): ElementScale => {
  const frame = readContainerFrame(element);
  const scaleX = frame?.scaleX ?? 1;
  const scaleY = frame?.scaleY ?? 1;

  // The zero-height overlay has no height to compare, so its Y scale follows X.
  return {
    scaleX,
    scaleY: element.offsetHeight === 0 && scaleY === 1 ? scaleX : scaleY,
  };
};

const readElementPaddingBox = (
  element: HTMLElement,
  rect: DOMRect,
  { scaleX, scaleY }: ElementScale
): ViewportBox => {
  const left = rect.left + element.clientLeft * scaleX;
  const top = rect.top + element.clientTop * scaleY;

  return {
    bottom:
      element.clientHeight > 0
        ? top + element.clientHeight * scaleY
        : rect.bottom,
    left,
    right:
      element.clientWidth > 0
        ? left + element.clientWidth * scaleX
        : rect.right,
    top,
  };
};

const intersectBoxes = (a: ViewportBox, b: ViewportBox): ViewportBox => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);

  return {
    bottom: Math.max(top, Math.min(a.bottom, b.bottom)),
    left,
    right: Math.max(left, Math.min(a.right, b.right)),
    top,
  };
};

const UNBOUNDED_BOX: ViewportBox = {
  bottom: Number.POSITIVE_INFINITY,
  left: Number.NEGATIVE_INFINITY,
  right: Number.POSITIVE_INFINITY,
  top: Number.NEGATIVE_INFINITY,
};

/**
 * Ancestors between the editable and the overlay clip nothing the overlay
 * draws, so `overlayClip` reapplies them. Ancestors of both already clip the
 * overlay: `hostClip` is their box, and `visibleViewport` is where a bookmarked
 * block is on screen.
 */
const computeBookmarkClipBoxes = (
  editable: HTMLElement,
  overlay: HTMLElement,
  editableRect: DOMRect,
  editableScale: ElementScale
) => {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  let overlayClip = readElementPaddingBox(
    editable,
    editableRect,
    editableScale
  );
  let hostClip = UNBOUNDED_BOX;
  const clippingAncestors: HTMLElement[] = [];

  for (
    let parent = editable.parentElement;
    parent && parent !== doc.body && parent !== doc.documentElement;
    parent = parent.parentElement
  ) {
    const style = win?.getComputedStyle(parent);

    if (!style) continue;

    const clipsX = CLIPPING_OVERFLOW_PATTERN.test(style.overflowX);
    const clipsY = CLIPPING_OVERFLOW_PATTERN.test(style.overflowY);

    if (!clipsX && !clipsY) continue;

    clippingAncestors.push(parent);

    const parentRect = parent.getBoundingClientRect();
    const parentBox = readElementPaddingBox(
      parent,
      parentRect,
      readElementScale(parent)
    );
    const clip: ViewportBox = {
      ...UNBOUNDED_BOX,
      ...(clipsX &&
        parentRect.width > 0 && {
          left: parentBox.left,
          right: parentBox.right,
        }),
      ...(clipsY &&
        parentRect.height > 0 && {
          bottom: parentBox.bottom,
          top: parentBox.top,
        }),
    };

    if (parent.contains(overlay)) {
      hostClip = intersectBoxes(hostClip, clip);
    } else {
      overlayClip = intersectBoxes(overlayClip, clip);
    }
  }

  return {
    clippingAncestors,
    hostClip,
    overlayClip,
    visibleViewport: intersectBoxes(overlayClip, hostClip),
  };
};

const findBookmarkDomNode = (
  editor: Editor,
  editable: HTMLElement,
  item: BookmarkListItem
): HTMLElement | null => {
  const direct = resolveDOMNode(editor, item.nodeKey);

  if (direct instanceof HTMLElement && editable.contains(direct)) {
    return direct;
  }

  for (const element of editable.querySelectorAll<HTMLElement>(
    '[data-bookmark]'
  )) {
    if (
      element.getAttribute('data-bookmark')?.toLowerCase() ===
      item.slug.toLowerCase()
    ) {
      return element;
    }
  }

  return null;
};

/** Places every on-screen bookmark ribbon and its popover in overlay coordinates. */
export const measureBookmarkOverlay = ({
  bookmarks,
  editable,
  editor,
  overlay,
  popoverOffsetHeight,
}: Readonly<{
  bookmarks: readonly BookmarkListItem[];
  editable: HTMLElement;
  editor: Editor;
  overlay: HTMLElement;
  popoverOffsetHeight: number | undefined;
}>): {
  clippingAncestors: readonly HTMLElement[];
  state: MeasuredOverlayState;
} => {
  const win = editable.ownerDocument.defaultView;
  const editableRect = editable.getBoundingClientRect();
  const overlayRect = overlay.getBoundingClientRect();
  const editableScale = readElementScale(editable);
  const overlayScale = readElementScale(overlay);
  const toOverlayX = (x: number) =>
    (x - overlayRect.left) / overlayScale.scaleX;
  const toOverlayY = (y: number) => (y - overlayRect.top) / overlayScale.scaleY;
  const relativeScaleX =
    overlayScale.scaleX > 0 ? editableScale.scaleX / overlayScale.scaleX : 1;
  const relativeScaleY =
    overlayScale.scaleY > 0 ? editableScale.scaleY / overlayScale.scaleY : 1;
  const hasLayout = editableRect.width > 0 || editableRect.height > 0;
  const clipBoxes = hasLayout
    ? computeBookmarkClipBoxes(editable, overlay, editableRect, editableScale)
    : null;
  const clip: MeasuredClipRect | null = clipBoxes
    ? {
        height: Math.max(
          0,
          (clipBoxes.overlayClip.bottom - clipBoxes.overlayClip.top) /
            overlayScale.scaleY
        ),
        left: toOverlayX(clipBoxes.overlayClip.left),
        top: toOverlayY(clipBoxes.overlayClip.top),
        width: Math.max(
          0,
          (clipBoxes.overlayClip.right - clipBoxes.overlayClip.left) /
            overlayScale.scaleX
        ),
      }
    : null;
  const visibleViewport = clipBoxes?.visibleViewport ?? null;
  const popoverViewportTop = visibleViewport
    ? Math.max(visibleViewport.top, 0)
    : 0;
  const popoverViewportBottom = visibleViewport
    ? win && win.innerHeight > 0
      ? Math.min(visibleViewport.bottom, win.innerHeight)
      : visibleViewport.bottom
    : 0;
  const visualViewport = win?.visualViewport;
  const viewportRight = visualViewport?.width
    ? visualViewport.offsetLeft + visualViewport.width
    : (win?.innerWidth ?? Number.POSITIVE_INFINITY);
  const popoverRight = clipBoxes
    ? toOverlayX(Math.min(clipBoxes.hostClip.right, viewportRight)) -
      POPOVER_EDGE_PADDING_PX
    : null;
  const popoverHeight =
    (popoverOffsetHeight || POPOVER_ESTIMATED_HEIGHT_PX) * overlayScale.scaleY;
  const indicators: MeasuredBookmarkIndicator[] = [];

  for (const item of bookmarks) {
    const domNode = findBookmarkDomNode(editor, editable, item);

    if (!domNode) continue;

    const blockRect = domNode.getBoundingClientRect();

    if (visibleViewport) {
      const indicatorViewportTop =
        blockRect.top + INDICATOR_TOP_OFFSET_PX * overlayScale.scaleY;
      const indicatorViewportBottom =
        indicatorViewportTop + INDICATOR_SIZE_PX * overlayScale.scaleY;

      if (
        indicatorViewportBottom <= visibleViewport.top ||
        indicatorViewportTop >= visibleViewport.bottom
      ) {
        continue;
      }

      if (
        blockRect.width > 0 &&
        (blockRect.right <= visibleViewport.left ||
          blockRect.left >= visibleViewport.right)
      ) {
        continue;
      }
    }

    const top = toOverlayY(blockRect.top);
    const bottom = toOverlayY(blockRect.bottom);
    const blockHeight = Math.max(0, bottom - top);
    const iconScale = Math.max(0.55, Math.min(1, relativeScaleY));
    const firstLineHeight = Math.min(blockHeight, 26 * relativeScaleY);
    const indicatorTop =
      relativeScaleY < 0.99
        ? top + firstLineHeight / 2 - INDICATOR_SIZE_PX / 2
        : top + INDICATOR_TOP_OFFSET_PX;
    const marginGap = 22 * Math.max(0.65, Math.min(1, relativeScaleX));
    const left = Math.max(
      toOverlayX(editableRect.left) + 2,
      toOverlayX(blockRect.left) - marginGap
    );
    const popoverAbove = visibleViewport
      ? popoverViewportBottom -
          (blockRect.bottom + POPOVER_GAP_PX * overlayScale.scaleY) <
          popoverHeight &&
        blockRect.top -
          POPOVER_GAP_PX * overlayScale.scaleY -
          popoverViewportTop >=
          popoverHeight
      : false;

    indicators.push({
      bottom,
      href: item.href,
      iconScale,
      indicatorTop,
      key: item.key,
      left,
      popoverAbove,
      slug: item.slug,
      text: item.text,
      top,
    });
  }

  return {
    clippingAncestors: clipBoxes?.clippingAncestors ?? [],
    state: { clip, indicators, popoverRight },
  };
};
