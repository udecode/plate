import { flip, type Middleware, offset, shift } from '@floating-ui/react';

import { escapeSuggestionCssString } from '@/registry/lib/suggestion-review';

const PILL_OFFSET_PX = 6;
const PILL_PADDING_PX = 8;
const PILL_CLEARANCE_PX = 2;
const PILL_HORIZONTAL_GAP_PX = 8;
const GUTTER_START_PROXIMITY_PX = 64;
const GROUP_BOTTOM_MAX_REACH_PX = 160;
const BLOCK_SELECTOR = '[data-editor-node="element"]:not([data-editor-inline])';
const VOID_OR_BOX_SELECTOR = 'table, hr, img, svg, canvas, [data-editor-void]';
const CLIPPING_OVERFLOW_RE = /(?:auto|clip|hidden|overlay|scroll)/;
const GUTTER_HANDLE_SELECTOR = '[data-dnd-gutter-for]';

type BoxRect = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

const intersectionArea = (a: BoxRect, b: BoxRect) => {
  const dx =
    Math.min(a.right + PILL_CLEARANCE_PX, b.right) -
    Math.max(a.left - PILL_CLEARANCE_PX, b.left);
  const dy =
    Math.min(a.bottom + PILL_CLEARANCE_PX, b.bottom) -
    Math.max(a.top - PILL_CLEARANCE_PX, b.top);

  return dx > 0 && dy > 0 ? dx * dy : 0;
};

const hasPaintedSize = (rect: Readonly<{ height: number; width: number }>) =>
  rect.width > 0 && rect.height > 0;

const resolveVisibleContainerRect = (span: HTMLElement): BoxRect | null => {
  const doc = span.ownerDocument;
  const view = doc.defaultView;
  if (!view || view.innerWidth <= 0 || view.innerHeight <= 0) return null;

  let left = 0;
  let top = 0;
  let right = view.innerWidth;
  let bottom = view.innerHeight;

  const start = span.closest('[contenteditable], [data-editor="true"]') ?? span;

  for (
    let el = start.parentElement;
    el && el !== doc.body && el !== doc.documentElement;
    el = el.parentElement
  ) {
    const style = view.getComputedStyle(el);
    if (!CLIPPING_OVERFLOW_RE.test(`${style.overflowX} ${style.overflowY}`)) {
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (!hasPaintedSize(rect)) continue;

    left = Math.max(left, rect.left);
    top = Math.max(top, rect.top);
    right = Math.min(right, rect.right);
    bottom = Math.min(bottom, rect.bottom);
  }

  return right > left && bottom > top ? { bottom, left, right, top } : null;
};

const isVisualBox = (element: Element, view: Window) => {
  if (element.matches(VOID_OR_BOX_SELECTOR)) return true;

  const style = view.getComputedStyle(element);
  const bg = style.backgroundColor;
  if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return true;

  return (
    Number.parseFloat(style.borderTopWidth) > 0 ||
    Number.parseFloat(style.borderRightWidth) > 0 ||
    Number.parseFloat(style.borderBottomWidth) > 0 ||
    Number.parseFloat(style.borderLeftWidth) > 0
  );
};

const collectBlockContentRects = (
  block: Element,
  textOnly: boolean
): BoxRect[] => {
  const doc = block.ownerDocument;
  const view = doc.defaultView;
  const blockRect = block.getBoundingClientRect();
  if (!view || !hasPaintedSize(blockRect)) return [];
  if (!textOnly && isVisualBox(block, view)) return [blockRect];

  const rects: BoxRect[] = [];
  const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();

  while (node) {
    if (node.textContent?.trim()) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (hasPaintedSize(rect)) rects.push(rect);
      }
    }
    node = walker.nextNode();
  }

  if (rects.length === 0 && !textOnly && block.textContent?.trim()) {
    return [blockRect];
  }

  return rects;
};

/** Content rects that pass `isNear`. The hovered block counts by its text alone. */
const collectContentRects = (
  editable: Element,
  currentBlock: Element,
  isNear: (rect: BoxRect) => boolean,
  excludeSelf = false
): BoxRect[] => {
  const rects: BoxRect[] = [];

  for (const block of editable.querySelectorAll(BLOCK_SELECTOR)) {
    const isSelf =
      block === currentBlock ||
      block.contains(currentBlock) ||
      currentBlock.contains(block);
    if (excludeSelf && isSelf) continue;
    if (!isNear(block.getBoundingClientRect())) continue;

    rects.push(...collectBlockContentRects(block, isSelf).filter(isNear));
  }

  return rects;
};

const measureContentOverlap = (
  editable: Element,
  currentBlock: Element,
  box: BoxRect,
  excludeSelf = false
) =>
  collectContentRects(
    editable,
    currentBlock,
    (rect) => intersectionArea(box, rect) > 0,
    excludeSelf
  ).reduce((overlap, rect) => overlap + intersectionArea(box, rect), 0);

const collectGroupSpanRects = (editable: Element, groupId: string): BoxRect[] =>
  Array.from(
    editable.querySelectorAll(
      `[data-suggestion~="${escapeSuggestionCssString(groupId)}"]`
    )
  ).flatMap((span) => {
    const lines = Array.from(span.getClientRects()).filter(hasPaintedSize);

    return lines.length > 0
      ? lines
      : [span.getBoundingClientRect()].filter(hasPaintedSize);
  });

const findClearHorizontalX = ({
  bandLeft,
  bandRight,
  currentBlock,
  editable,
  idealX,
  pillH,
  pillW,
  top,
}: {
  bandLeft: number;
  bandRight: number;
  currentBlock: Element;
  editable: Element;
  idealX: number;
  pillH: number;
  pillW: number;
  top: number;
}): number | null => {
  if (bandRight - bandLeft < pillW) return null;

  const obstacles = collectContentRects(
    editable,
    currentBlock,
    (rect) =>
      rect.bottom >= top - PILL_CLEARANCE_PX &&
      rect.top <= top + pillH + PILL_CLEARANCE_PX
  )
    .map((rect) => ({
      left: rect.left - PILL_HORIZONTAL_GAP_PX,
      right: rect.right + PILL_HORIZONTAL_GAP_PX,
    }))
    .filter(
      (interval) => interval.right > bandLeft && interval.left < bandRight
    )
    .sort((a, b) => a.left - b.left);

  const merged: Array<{ left: number; right: number }> = [];
  for (const interval of obstacles) {
    const last = merged.at(-1);
    if (last && interval.left <= last.right) {
      last.right = Math.max(last.right, interval.right);
    } else {
      merged.push({ ...interval });
    }
  }

  let cursor = bandLeft;
  let bestX: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  const considerGap = (gapLeft: number, gapRight: number) => {
    if (gapRight - gapLeft < pillW) return;
    const candidate = Math.min(Math.max(idealX, gapLeft), gapRight - pillW);
    const distance = Math.abs(candidate - idealX);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestX = candidate;
    }
  };

  for (const obstacle of merged) {
    considerGap(cursor, Math.min(obstacle.left, bandRight));
    cursor = Math.max(cursor, obstacle.right);
  }
  considerGap(cursor, bandRight);

  return bestX;
};

const hasVisibleGutterObstacle = (
  editable: Element,
  currentBlock: Element,
  box: BoxRect
) => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  if (!view) return false;

  for (const contentRect of collectBlockContentRects(currentBlock, true)) {
    if (intersectionArea(box, contentRect) > 0) return true;
  }

  let host: Element | null = editable.closest('[data-slot="editor-container"]');
  if (!host) {
    host = editable.parentElement;
    while (
      host &&
      host !== doc.body &&
      host !== doc.documentElement &&
      view.getComputedStyle(host).display === 'contents'
    ) {
      host = host.parentElement;
    }
  }
  host ??= editable;

  for (const handle of host.querySelectorAll(GUTTER_HANDLE_SELECTOR)) {
    const style = view.getComputedStyle(handle);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      Number.parseFloat(style.opacity) === 0
    ) {
      continue;
    }

    const rect = handle.getBoundingClientRect();
    if (hasPaintedSize(rect) && intersectionArea(box, rect) > 0) return true;
  }

  return false;
};

type CollisionMiddlewareData = Readonly<{
  resolved?: boolean;
  targetLeft?: number;
  targetTop?: number;
}>;

// Keeps the hover pill from covering preceding headings, sibling blocks, or
// other lines of the hovered suggestion: slides along the clear top band of
// the suggestion, tucks into a clear margin gutter, or flips below the
// suggestion's last line when line 2 sits directly underneath.
const avoidBlockCollision = (
  span: HTMLElement,
  groupId: string
): Middleware => ({
  fn({ elements, middlewareData, placement, rects, x, y }) {
    const prev = middlewareData.suggestionBlockCollision as
      | CollisionMiddlewareData
      | undefined;
    const floatingRect = elements.floating.getBoundingClientRect();
    const pillW = rects.floating.width || floatingRect.width;
    const pillH = rects.floating.height || floatingRect.height;
    const refRect = elements.reference.getBoundingClientRect();
    const floatingLeft =
      refRect.left + (refRect.width - rects.floating.width) / 2;

    if (prev?.resolved) {
      if (
        prev.targetLeft !== undefined &&
        prev.targetTop !== undefined &&
        hasPaintedSize(refRect) &&
        pillW > 0 &&
        pillH > 0
      ) {
        const floatingTop =
          placement === 'bottom'
            ? refRect.bottom + PILL_OFFSET_PX
            : refRect.top - PILL_OFFSET_PX - rects.floating.height;
        return {
          x: x + (prev.targetLeft - floatingLeft),
          y: y + (prev.targetTop - floatingTop),
        };
      }
      return {};
    }

    if (placement !== 'top') return {};

    const editable = span.closest('[contenteditable], [data-editor="true"]');
    const currentBlock = span.closest(BLOCK_SELECTOR);
    if (!editable || !currentBlock) {
      return { data: { resolved: true } };
    }

    const container = resolveVisibleContainerRect(span);
    if (!container || pillW <= 0 || pillH <= 0 || !hasPaintedSize(refRect)) {
      return { data: { resolved: true } };
    }

    const minLeft = container.left + PILL_PADDING_PX;
    const maxLeft = Math.max(
      minLeft,
      container.right - PILL_PADDING_PX - pillW
    );
    const defaultLeft = refRect.left + (refRect.width - pillW) / 2;
    const clampedX = Math.min(Math.max(defaultLeft, minLeft), maxLeft);
    const topY = refRect.top - PILL_OFFSET_PX - pillH;
    const pillBox = (left: number, top: number): BoxRect => ({
      bottom: top + pillH,
      left,
      right: left + pillW,
      top,
    });
    const clearXAlong = (lines: readonly BoxRect[], top: number) =>
      findClearHorizontalX({
        bandLeft: Math.max(
          minLeft,
          Math.min(refRect.left, ...lines.map((rect) => rect.left)) -
            PILL_PADDING_PX
        ),
        bandRight: Math.min(
          container.right - PILL_PADDING_PX,
          Math.max(refRect.right, ...lines.map((rect) => rect.right)) +
            PILL_PADDING_PX
        ),
        currentBlock,
        editable,
        idealX: clampedX,
        pillH,
        pillW,
        top,
      });
    const topBox = pillBox(clampedX, topY);
    const topOverflows = topBox.top < container.top + PILL_PADDING_PX / 2;
    const topOverlap = measureContentOverlap(editable, currentBlock, topBox);

    if (!topOverflows && topOverlap === 0) {
      return { data: { resolved: true } };
    }

    // 1. Slide horizontally along the top band of the hovered suggestion line
    // when a short heading occupies only part of the band above it.
    const groupRects = collectGroupSpanRects(editable, groupId);
    const topLineRects = groupRects.filter(
      (rect) => rect.bottom > refRect.top - 4 && rect.top < refRect.bottom + 4
    );
    if (!topOverflows && topLineRects.length > 0) {
      const slidX = clearXAlong(topLineRects, topY);
      if (slidX !== null) {
        return {
          data: { resolved: true },
          x: x + (slidX - floatingLeft),
        };
      }
    }

    // 2. Tuck into the inline-start margin gutter when wide and unobstructed.
    const currentBlockRect = currentBlock.getBoundingClientRect();
    const view = span.ownerDocument.defaultView;
    const isRtl =
      (view?.getComputedStyle(currentBlock).direction ?? 'ltr') === 'rtl';
    const startDistance = isRtl
      ? currentBlockRect.right - refRect.right
      : refRect.left - currentBlockRect.left;

    if (
      hasPaintedSize(currentBlockRect) &&
      startDistance <= GUTTER_START_PROXIMITY_PX
    ) {
      const gutterPlacement = isRtl ? 'right' : 'left';
      const gutterX = isRtl
        ? refRect.right + PILL_OFFSET_PX
        : refRect.left - PILL_OFFSET_PX - pillW;
      const gutterY = refRect.top + (refRect.height - pillH) / 2;
      const gutterBox = pillBox(gutterX, gutterY);
      const gutterFits =
        gutterBox.left >= container.left + PILL_PADDING_PX &&
        gutterBox.right <= container.right - PILL_PADDING_PX &&
        gutterBox.top >= container.top + PILL_PADDING_PX / 2 &&
        gutterBox.bottom <= container.bottom - PILL_PADDING_PX / 2;

      if (
        gutterFits &&
        measureContentOverlap(editable, currentBlock, gutterBox, true) === 0 &&
        !hasVisibleGutterObstacle(editable, currentBlock, gutterBox)
      ) {
        return {
          data: { resolved: true },
          reset: { placement: gutterPlacement },
        };
      }
    }

    // 3. Flip directly below the hovered line when completely clear of text.
    const bottomBox = pillBox(clampedX, refRect.bottom + PILL_OFFSET_PX);
    const bottomOverflows =
      bottomBox.bottom > container.bottom - PILL_PADDING_PX / 2;
    const bottomOverlap = measureContentOverlap(
      editable,
      currentBlock,
      bottomBox
    );

    if (!bottomOverflows && bottomOverlap === 0) {
      return {
        data: { resolved: true },
        reset: { placement: 'bottom' },
      };
    }

    // 4. For multi-line suggestions where line 2 sits under line 1, anchor
    // below the suggestion's last line (sliding clear of any following heading).
    const groupBottom =
      groupRects.length > 0
        ? Math.max(...groupRects.map((rect) => rect.bottom))
        : refRect.bottom;
    if (
      groupBottom > refRect.bottom + 2 &&
      groupBottom - refRect.bottom <= GROUP_BOTTOM_MAX_REACH_PX
    ) {
      const belowGroupY = groupBottom + PILL_OFFSET_PX;
      if (belowGroupY + pillH <= container.bottom - PILL_PADDING_PX / 2) {
        const lastLineRects = groupRects.filter(
          (rect) => rect.bottom >= groupBottom - 4
        );
        const clearBelowX = clearXAlong(lastLineRects, belowGroupY);
        if (clearBelowX !== null) {
          return {
            data: {
              resolved: true,
              targetLeft: clearBelowX,
              targetTop: belowGroupY,
            },
            reset: { placement: 'bottom' },
          };
        }
      }
    }

    // 5. Fallback: pick whichever side has less overlap with other blocks.
    const topOtherOverlap = measureContentOverlap(
      editable,
      currentBlock,
      topBox,
      true
    );
    const bottomOtherOverlap = measureContentOverlap(
      editable,
      currentBlock,
      bottomBox,
      true
    );

    if (
      !bottomOverflows &&
      (topOverflows ||
        bottomOverlap < topOverlap ||
        bottomOtherOverlap < topOtherOverlap)
    ) {
      return {
        data: { resolved: true },
        reset: { placement: 'bottom' },
      };
    }

    return { data: { resolved: true } };
  },
  name: 'suggestionBlockCollision',
});

/** Places the hover pill beside the hovered suggestion, clear of other text. */
export const suggestionPillMiddleware = (
  span: HTMLElement,
  groupId: string
): Middleware[] => {
  const withinCanvas = () => {
    const rect = resolveVisibleContainerRect(span);

    return {
      boundary: rect
        ? {
            height: rect.bottom - rect.top,
            width: rect.right - rect.left,
            x: rect.left,
            y: rect.top,
          }
        : undefined,
      padding: PILL_PADDING_PX,
    };
  };

  return [
    offset(PILL_OFFSET_PX),
    avoidBlockCollision(span, groupId),
    flip(withinCanvas),
    shift(withinCanvas),
  ];
};
