'use client';

import {
  autoUpdate,
  flip,
  type Middleware,
  offset,
  shift,
  useFloating,
} from '@floating-ui/react';
import {
  CheckIcon,
  MessageSquareTextIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  rangeIsExpanded,
  selectionGet,
  hasPlugin,
  provide,
  slotFacet,
} from 'platejs';
import {
  AUTHORED_COLOR_COUNT,
  type AuthoredChangeGroup,
  AuthoredPlugin,
  suggestionColorOf,
  authoredChanges,
  authoredGroupOf,
  authoredSubscribeRefusals,
  authoredView,
} from 'platejs/authored';
import { AuthoredReactPlugin, useActiveAuthored } from 'platejs/authored/react';
import { CommentsPlugin } from 'platejs/comments/react';
import {
  type EditableSiblingProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  reactRenderFacet,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { resolveOverlayPortalContainer } from '@/registry/components/editor/toolbar-overlay';
import {
  isAIAuthorId,
  useUser,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import {
  areRelatedSuggestionsOwnedByEditor,
  buildActiveSuggestionCss,
  canRewindSuggestionDecision,
  decideSuggestionGroup,
  escapeSuggestionCssString,
  formatConflictAuthorsLabel,
  formatSuggestionAppliedMessage,
  formatSuggestionOutcomeMessage,
  readGroupConflictAuthors,
  rewindSuggestionDecision,
  sameStringArray,
  snapshotConflictAuthorById,
  type SuggestionDecisionAction,
} from '@/registry/lib/suggestion-review';
import {
  getOptionalSyncApi,
  useOptionalSyncStatus,
} from '@/registry/lib/sync-status';

const HOVER_REASON_LIMIT = 16;

const readHoverReason = (
  editor: ReturnType<typeof useEditor>,
  groupId: string
): string | null => {
  const changes = authoredChanges(editor, {
    group: groupId,
    limit: HOVER_REASON_LIMIT,
  }).items;

  for (const { data } of changes) {
    if (typeof data?.reason === 'string') {
      const trimmed = data.reason.trim();

      if (trimmed) return trimmed;
    }
  }

  return null;
};

const slotColor = (slot: number) => `var(--editor-suggestion-${slot + 1})`;

const tint = (color: string, percent: number) =>
  `color-mix(in oklab, ${color} ${percent}%, transparent)`;

const restingDeclarations = (slot: number) => {
  const color = slotColor(slot);

  return `--suggestion-bg:${tint(color, 14)};--suggestion-fg:${color};--suggestion-hover:${tint(color, 22)};`;
};

function SuggestionColorStyles({ editableRef }: EditableSiblingProps) {
  const scopeId = React.useId();
  const { activeId } = useActiveAuthored();
  // The active change's card, read again after each review commit, so the
  // active rule follows the card through a merge or a new oldest change.
  const activeCard = useEditorSelector((editor) => {
    const card = activeId ? authoredGroupOf(editor, activeId) : null;

    return card
      ? {
          color: suggestionColorOf(card.authorId, { userId: editor.userId }),
          id: card.id,
        }
      : null;
  });

  useIsomorphicLayoutEffect(() => {
    const root = editableRef.current;
    if (!root) return undefined;

    root.setAttribute('data-editor-suggestion-scope', scopeId);

    return () => {
      if (root.getAttribute('data-editor-suggestion-scope') === scopeId) {
        root.removeAttribute('data-editor-suggestion-scope');
      }
    };
  }, [editableRef, scopeId]);

  const scope = `[data-editor-suggestion-scope="${escapeSuggestionCssString(scopeId)}"]`;
  const rules = [
    `${scope} :where([data-editor-authored-change]){${restingDeclarations(0)}}`,
    ...Array.from(
      { length: AUTHORED_COLOR_COUNT },
      (_, slot) =>
        `${scope} [data-editor-authored-color="${slot}"]{${restingDeclarations(slot)}}`
    ),
    // The `ai` author hashes to the rust slot, which reads as an error beside a
    // strikethrough; its edits take the indigo slot. Agent authors take emerald.
    `${scope} [data-editor-authored-author="ai"]{--editor-suggestion-5:var(--editor-suggestion-7);}`,
    `${scope} [data-editor-authored-author^="agent:"]{--editor-suggestion-5:var(--editor-suggestion-1);}`,
    activeCard
      ? buildActiveSuggestionCss({
          colorSlot: activeCard.color,
          groupId: activeCard.id,
          scopeAttr: 'data-editor-suggestion-scope',
          scopeId,
        })
      : '',
  ];

  return (
    <style
      data-editor-suggestion-active={activeId ?? undefined}
      data-editor-suggestion-colors=""
      suppressHydrationWarning
    >
      {rules.join('')}
    </style>
  );
}

const refusedPlaces = new Intl.ListFormat('en');

function vetoMessage(reasons: readonly string[]) {
  return reasons.length > 0
    ? `Suggesting is off in ${refusedPlaces.format(reasons)} for now. Switch to Editing to change them.`
    : 'Suggesting cannot record this change yet. Switch to Editing to make it.';
}

function SuggestionRefusals() {
  const editor = useEditor();

  React.useEffect(
    () =>
      authoredSubscribeRefusals(editor, (refusal) => {
        const view = authoredView(editor);
        const unrecorded =
          'intent' in view && view.intent === 'edit'
            ? 'Editing cannot record this change next to a pending suggestion yet. Accept or reject that suggestion first.'
            : refusal.message ||
              'Suggesting cannot record this change yet. Switch to Editing to make it.';

        toast.error(
          refusal.code === 'veto'
            ? vetoMessage(refusal.reasons)
            : refusal.code === 'generated-values'
              ? 'Suggesting is off in this editor.'
              : unrecorded,
          { id: 'suggestion-refusal' }
        );
      }),
    [editor]
  );

  return null;
}

const HOVER_INTENT_DELAY_MS = 250;
const HOVER_LEAVE_DELAY_MS = 250;
// A pointer must travel this far before a typing or click suppression lifts,
// so the jitter of a resting hand never reopens the pill.
const HOVER_RESUME_DISTANCE_PX = 4;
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
const HOVER_SPAN_SELECTOR =
  '[data-editor-authored-change][data-editor-authored-groups]';
const MODIFIER_KEYS = new Set([
  'Alt',
  'AltGraph',
  'CapsLock',
  'Control',
  'Fn',
  'Hyper',
  'Meta',
  'OS',
  'Shift',
  'Super',
]);

type HoverTarget = Readonly<{
  groupId: string;
  span: HTMLElement;
  x: number;
  y: number;
}>;

type BoxRect = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

const intersectionArea = (a: BoxRect, b: BoxRect, padding = 0) => {
  const dx =
    Math.min(a.right + padding, b.right) - Math.max(a.left - padding, b.left);
  const dy =
    Math.min(a.bottom + padding, b.bottom) - Math.max(a.top - padding, b.top);

  return dx > 0 && dy > 0 ? dx * dy : 0;
};

const hasPaintedSize = (rect: Readonly<{ height: number; width: number }>) =>
  rect.width > 0 && rect.height > 0;

const resolveClippingBoundary = (span: HTMLElement) => {
  const rect = resolveVisibleContainerRect(span);
  if (!rect) return undefined;

  return {
    height: rect.bottom - rect.top,
    width: rect.right - rect.left,
    x: rect.left,
    y: rect.top,
  };
};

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
  doc: Document,
  view: Window,
  textOnly = false
): BoxRect[] => {
  const blockRect = block.getBoundingClientRect();
  if (!hasPaintedSize(blockRect)) return [];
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

const collectAllContentRects = (
  editable: Element,
  currentBlock: Element,
  stripTop: number,
  stripBottom: number
): BoxRect[] => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  if (!view) return [];

  const rects: BoxRect[] = [];

  for (const block of editable.querySelectorAll(BLOCK_SELECTOR)) {
    const blockRect = block.getBoundingClientRect();
    if (
      !hasPaintedSize(blockRect) ||
      blockRect.bottom < stripTop - PILL_CLEARANCE_PX ||
      blockRect.top > stripBottom + PILL_CLEARANCE_PX
    ) {
      continue;
    }

    const isSelf =
      block === currentBlock ||
      block.contains(currentBlock) ||
      currentBlock.contains(block);

    for (const contentRect of collectBlockContentRects(
      block,
      doc,
      view,
      isSelf
    )) {
      if (
        contentRect.bottom >= stripTop - PILL_CLEARANCE_PX &&
        contentRect.top <= stripBottom + PILL_CLEARANCE_PX
      ) {
        rects.push(contentRect);
      }
    }
  }

  return rects;
};

const measureContentOverlap = (
  editable: Element,
  currentBlock: Element,
  box: BoxRect,
  excludeSelf = false
) => {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  if (!view) return 0;

  let overlap = 0;

  for (const block of editable.querySelectorAll(BLOCK_SELECTOR)) {
    const isSelf =
      block === currentBlock ||
      block.contains(currentBlock) ||
      currentBlock.contains(block);
    if (excludeSelf && isSelf) continue;

    const blockRect = block.getBoundingClientRect();
    if (intersectionArea(box, blockRect, PILL_CLEARANCE_PX) === 0) continue;

    for (const contentRect of collectBlockContentRects(
      block,
      doc,
      view,
      isSelf
    )) {
      overlap += intersectionArea(box, contentRect, PILL_CLEARANCE_PX);
    }
  }

  return overlap;
};

const collectGroupSpanRects = (
  editable: Element,
  groupId: string
): BoxRect[] => {
  const selector = `[data-editor-authored-change][data-editor-authored-groups~="${escapeSuggestionCssString(
    groupId
  )}"]`;
  const rects: BoxRect[] = [];

  for (const el of editable.querySelectorAll(selector)) {
    const clientRects = el.getClientRects();
    let pushed = false;
    for (const rect of clientRects) {
      if (hasPaintedSize(rect)) {
        rects.push(rect);
        pushed = true;
      }
    }
    if (!pushed) {
      const box = el.getBoundingClientRect();
      if (hasPaintedSize(box)) rects.push(box);
    }
  }

  return rects;
};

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

  const obstacles = collectAllContentRects(
    editable,
    currentBlock,
    top,
    top + pillH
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

  for (const contentRect of collectBlockContentRects(
    currentBlock,
    doc,
    view,
    true
  )) {
    if (intersectionArea(box, contentRect, PILL_CLEARANCE_PX) > 0) return true;
  }

  const host =
    editable.closest('[data-slot="editor-container"]') ??
    editable.parentElement ??
    editable;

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
    if (
      hasPaintedSize(rect) &&
      intersectionArea(box, rect, PILL_CLEARANCE_PX) > 0
    ) {
      return true;
    }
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

    if (prev?.resolved) {
      if (
        prev.targetLeft !== undefined &&
        prev.targetTop !== undefined &&
        hasPaintedSize(refRect) &&
        pillW > 0 &&
        pillH > 0
      ) {
        const floatingLeft =
          refRect.left + (refRect.width - rects.floating.width) / 2;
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
    const floatingLeft =
      refRect.left + (refRect.width - rects.floating.width) / 2;
    const clampedX = Math.min(Math.max(defaultLeft, minLeft), maxLeft);
    const topY = refRect.top - PILL_OFFSET_PX - pillH;
    const topBox: BoxRect = {
      bottom: topY + pillH,
      left: clampedX,
      right: clampedX + pillW,
      top: topY,
    };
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
      const lineLeft = Math.min(
        refRect.left,
        ...topLineRects.map((rect) => rect.left)
      );
      const lineRight = Math.max(
        refRect.right,
        ...topLineRects.map((rect) => rect.right)
      );
      const slidX = findClearHorizontalX({
        bandLeft: Math.max(minLeft, lineLeft - PILL_PADDING_PX),
        bandRight: Math.min(
          container.right - PILL_PADDING_PX,
          lineRight + PILL_PADDING_PX
        ),
        currentBlock,
        editable,
        idealX: clampedX,
        pillH,
        pillW,
        top: topY,
      });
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
      const gutterBox: BoxRect = {
        bottom: gutterY + pillH,
        left: gutterX,
        right: gutterX + pillW,
        top: gutterY,
      };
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
    const bottomY = refRect.bottom + PILL_OFFSET_PX;
    const bottomBox: BoxRect = {
      bottom: bottomY + pillH,
      left: clampedX,
      right: clampedX + pillW,
      top: bottomY,
    };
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
        const lastLeft = Math.min(
          refRect.left,
          ...lastLineRects.map((rect) => rect.left)
        );
        const lastRight = Math.max(
          refRect.right,
          ...lastLineRects.map((rect) => rect.right)
        );
        const clearBelowX = findClearHorizontalX({
          bandLeft: Math.max(minLeft, lastLeft - PILL_PADDING_PX),
          bandRight: Math.min(
            container.right - PILL_PADDING_PX,
            lastRight + PILL_PADDING_PX
          ),
          currentBlock,
          editable,
          idealX: clampedX,
          pillH,
          pillW,
          top: belowGroupY,
        });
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

const reviewCardSelector = (groupId: string) =>
  `[data-suggestion-review="${escapeSuggestionCssString(groupId)}"]`;

const isReviewCardOpen = (ownerDocument: Document, groupId: string) =>
  Boolean(ownerDocument.querySelector(reviewCardSelector(groupId)));

// A wrapped suggestion has one rect per line; anchoring to the line under the
// pointer keeps the pill above the hovered word instead of the whole span.
const rectNearPointer = ({ span, x, y }: HoverTarget) => {
  let nearest: DOMRect | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const rect of span.getClientRects()) {
    if (rect.width === 0 && rect.height === 0) continue;
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    const distance = dx * dx + dy * dy;

    if (distance < nearestDistance) {
      nearest = rect;
      nearestDistance = distance;
    }
  }

  return nearest ?? span.getBoundingClientRect();
};

const focusReviewComposer = (ownerDocument: Document, groupId: string) => {
  const view = ownerDocument.defaultView;
  if (!view) return;

  // The review card mounts after the active id commits; give it two frames.
  let attempts = 2;
  const tryFocus = () => {
    const composer = ownerDocument
      .querySelector(reviewCardSelector(groupId))
      ?.querySelector<HTMLElement>('[aria-label="Comment on suggestion"]');

    if (composer) {
      composer.focus();
      return;
    }
    attempts -= 1;
    if (attempts > 0) view.requestAnimationFrame(tryFocus);
  };

  view.requestAnimationFrame(tryFocus);
};

function SuggestionHoverPill({
  group,
  onClose,
  onPointerEnter,
  onPointerLeave,
  onPointerMove,
  target,
}: {
  group: AuthoredChangeGroup;
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onPointerMove: () => void;
  target: HoverTarget;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { activeId, setActiveId } = useActiveAuthored();
  const commentsInstalled = hasPlugin(editor, CommentsPlugin);
  const syncApi = getOptionalSyncApi(editor);
  const syncStatus = useOptionalSyncStatus(syncApi ? editor : null);
  const syncOpening = syncApi !== null && syncStatus.connection === 'opening';
  const syncDecideDenied = syncApi !== null && syncStatus.decide === false;
  const isOwnGroup =
    editor.userId !== undefined && group.authorId === editor.userId;
  const canAccept = !readOnly && !syncOpening && !syncDecideDenied;
  const canReject =
    !readOnly && !syncOpening && (!syncDecideDenied || isOwnGroup);
  const groupKey = `${group.id}:${group.revision}`;
  const [blockedState, setBlockedState] = React.useState<{
    groupKey: string;
    related: readonly string[];
  } | null>(null);
  const relatedIds =
    blockedState?.groupKey === groupKey ? blockedState.related : [];
  const allRelatedOwned = useEditorSelector(
    (current) =>
      !syncDecideDenied ||
      areRelatedSuggestionsOwnedByEditor(current, relatedIds),
    { dependsOn: ['document', 'authored'] }
  );
  const canRejectRelated = canReject && (!syncDecideDenied || allRelatedOwned);
  const userDirectory = useUserDirectory();
  const resolveAuthorName = (id: string) => userDirectory.getUser(id)?.name;
  const authorProfile = useUser(group.authorId);
  const isAI = isAIAuthorId(group.authorId);
  const authorName =
    authorProfile?.name ?? (group.authorId !== 'local' ? group.authorId : null);
  const authorColor = slotColor(
    suggestionColorOf(group.authorId, { userId: editor.userId })
  );
  const conflictAuthors = useEditorSelector(
    (current) => readGroupConflictAuthors(current, group.id),
    {
      dependsOn: ['document', 'authored'],
      equalityFn: sameStringArray,
    }
  );
  const conflictLabel = formatConflictAuthorsLabel(
    conflictAuthors,
    resolveAuthorName
  );
  const reason = useEditorSelector(
    (current) => readHoverReason(current, group.id),
    { dependsOn: ['document', 'authored'] }
  );
  const authorTooltip = [authorName, conflictLabel, reason]
    .filter(Boolean)
    .join(' · ');

  const [floating, setFloating] = React.useState<HTMLElement | null>(null);
  const { floatingStyles, isPositioned, placement, refs } = useFloating({
    elements: { floating },
    middleware: [
      offset(PILL_OFFSET_PX),
      avoidBlockCollision(target.span, group.id),
      flip(() => ({
        boundary: resolveClippingBoundary(target.span),
        padding: PILL_PADDING_PX,
      })),
      shift(() => ({
        boundary: resolveClippingBoundary(target.span),
        padding: PILL_PADDING_PX,
      })),
    ],
    open: true,
    placement: 'top',
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
  });

  React.useLayoutEffect(() => {
    refs.setPositionReference({
      contextElement: target.span,
      getBoundingClientRect: () => rectNearPointer(target),
    });
  }, [refs, target]);

  const decide = (
    action: SuggestionDecisionAction,
    related: readonly string[] = []
  ) => {
    const conflictAuthorById =
      action === 'accept' ? snapshotConflictAuthorById(editor) : undefined;
    const result = decideSuggestionGroup({
      action,
      editor,
      group,
      related,
      syncDecideDenied,
    });

    if (result.status === 'applied' || result.status === 'unchanged') {
      if (activeId && !authoredGroupOf(editor, activeId)) setActiveId(null);
      if (result.status === 'applied') {
        const rewindChangeId = result.ids[0];
        const canUndoDecision = canRewindSuggestionDecision(
          editor,
          rewindChangeId
        );

        toast(
          formatSuggestionAppliedMessage({
            action,
            conflictAuthorById,
            dropped: result.dropped,
            resolveAuthorName,
          }),
          {
            id: 'suggestion-decision',
            ...(canUndoDecision && rewindChangeId
              ? {
                  action: {
                    label: 'Undo',
                    onClick: () => {
                      if (!rewindSuggestionDecision(editor, rewindChangeId)) {
                        toast.info('That decision can no longer be undone.', {
                          id: 'suggestion-decision',
                        });
                      }
                    },
                  },
                }
              : {}),
          }
        );
      }
      onClose();
      return;
    }

    if (result.status === 'blocked') {
      if (result.with.length > 0) {
        setBlockedState({ groupKey, related: result.with });
      }
      return;
    }

    const message = formatSuggestionOutcomeMessage(result);

    if (message) {
      toast.error(message, { id: 'suggestion-decision' });
    }
  };

  const comment = () => {
    onClose();
    setActiveId(group.id);
    focusReviewComposer(target.span.ownerDocument, group.id);
  };

  const portalRoot = resolveOverlayPortalContainer(target.span);

  if (!portalRoot) return null;

  return createPortal(
    <div
      ref={setFloating}
      aria-label="Suggestion quick actions"
      className="z-50 flex items-center gap-0.5 rounded-md border border-border/80 bg-popover/95 p-0.5 text-popover-foreground shadow-md backdrop-blur-xs print:hidden"
      data-placement={placement}
      data-slot="suggestion-hover-pill"
      data-state="open"
      data-suggestion-hover-group={group.id}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerMove={onPointerMove}
      role="toolbar"
      style={{
        ...floatingStyles,
        visibility: isPositioned ? undefined : 'hidden',
      }}
    >
      {relatedIds.length > 0 ? (
        <>
          <span
            className="px-1.5 text-xs whitespace-nowrap text-muted-foreground"
            role="alert"
          >
            Affects {relatedIds.length} related
          </span>
          <Button
            className="h-6 px-2 text-xs"
            data-ink-passthrough=""
            disabled={!canAccept}
            onClick={() => decide('accept', relatedIds)}
            onMouseDown={(event) => event.preventDefault()}
            size="xs"
            variant="ghost"
          >
            Accept related
          </Button>
          <Button
            className="h-6 px-2 text-xs"
            data-ink-passthrough=""
            disabled={!canRejectRelated}
            onClick={() => decide('reject', relatedIds)}
            onMouseDown={(event) => event.preventDefault()}
            size="xs"
            variant="ghost"
          >
            Reject related
          </Button>
        </>
      ) : (
        <>
          {(authorName || conflictLabel) && (
            <>
              <span
                className="inline-flex max-w-32 items-center gap-1.5 ps-1.5 pe-1 text-[11px] leading-none text-muted-foreground select-none"
                data-slot="suggestion-hover-author"
                title={authorTooltip || undefined}
              >
                {isAI ? (
                  <PlateAiIcon className="size-3 shrink-0 text-muted-foreground" />
                ) : (
                  authorName && (
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: authorColor }}
                    />
                  )
                )}
                {authorName && (
                  <span className="truncate font-medium text-foreground/90">
                    {authorName}
                  </span>
                )}
                {conflictLabel && (
                  <TriangleAlertIcon
                    aria-label={conflictLabel}
                    className="size-3 shrink-0 text-amber-600 dark:text-amber-400"
                    data-slot="suggestion-hover-conflict"
                  />
                )}
              </span>
              <span
                aria-hidden="true"
                className="mx-0.5 h-3.5 w-px bg-border"
              />
            </>
          )}
          <Button
            aria-label="Accept suggestion"
            className="size-6 p-1 text-muted-foreground hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-400"
            data-ink-passthrough=""
            disabled={!canAccept}
            onClick={() => decide('accept')}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-xs"
            title="Accept suggestion"
            variant="ghost"
          >
            <CheckIcon className="size-3.5" />
          </Button>
          <Button
            aria-label="Reject suggestion"
            className="size-6 p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            data-ink-passthrough=""
            disabled={!canReject}
            onClick={() => decide('reject')}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-xs"
            title="Reject suggestion"
            variant="ghost"
          >
            <XIcon className="size-3.5" />
          </Button>
          {commentsInstalled && (
            <>
              <span aria-hidden className="mx-0.5 h-3.5 w-px bg-border" />
              <Button
                aria-label="Comment on suggestion"
                className="size-6 p-1 text-muted-foreground hover:text-foreground"
                data-ink-passthrough=""
                onClick={comment}
                size="icon-xs"
                title="Comment on suggestion"
                variant="ghost"
              >
                <MessageSquareTextIcon className="size-3.5" />
              </Button>
            </>
          )}
        </>
      )}
    </div>,
    portalRoot
  );
}

/**
 * Hover quick actions for pending suggestions: rests on a suggested span for
 * 250ms to show Accept, Reject and (with comments) Comment above it. Typing,
 * selecting, clicking, scrolling, viewing and an open review card all keep it
 * away.
 */
export function SuggestionHoverActions({
  editableRef,
  enabled = true,
}: EditableSiblingProps & { enabled?: boolean }) {
  const readOnly = useEditorReadOnly();
  const { activeId } = useActiveAuthored();
  const quiet = useEditorSelector(
    (editor) => {
      const selection = selectionGet(editor);

      return (
        (hasPlugin(editor, AuthoredPlugin) &&
          'preview' in authoredView(editor)) ||
        (!!selection && rangeIsExpanded(selection))
      );
    },
    { dependsOn: ['selection', 'authored'] }
  );
  const active = enabled && !readOnly && !quiet;
  const [target, setTarget] = React.useState<HoverTarget | null>(null);
  const group = useEditorSelector(
    (editor) => (target ? authoredGroupOf(editor, target.groupId) : null),
    { dependsOn: ['document', 'authored'] }
  );
  const targetRef = React.useRef(target);
  const intentRef = React.useRef<{
    target: HoverTarget;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const leaveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const pointerInPillRef = React.useRef(false);
  // Where the pointer was when typing or a click hid the pill; null when the
  // pill may open again.
  const suppressedAtRef = React.useRef<{ x: number; y: number } | null>(null);
  const lastPointerRef = React.useRef({ x: 0, y: 0 });

  const cancelIntent = React.useCallback(() => {
    if (!intentRef.current) return;
    clearTimeout(intentRef.current.timer);
    intentRef.current = null;
  }, []);
  const cancelLeave = React.useCallback(() => {
    if (leaveTimerRef.current === null) return;
    clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = null;
  }, []);
  const show = React.useCallback((next: HoverTarget | null) => {
    targetRef.current = next;
    setTarget(next);
  }, []);
  const close = React.useCallback(() => {
    pointerInPillRef.current = false;
    cancelIntent();
    cancelLeave();
    show(null);
  }, [cancelIntent, cancelLeave, show]);
  const scheduleLeave = React.useCallback(() => {
    if (
      pointerInPillRef.current ||
      leaveTimerRef.current !== null ||
      !targetRef.current
    ) {
      return;
    }
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      show(null);
    }, HOVER_LEAVE_DELAY_MS);
  }, [show]);
  const enterPill = React.useCallback(() => {
    pointerInPillRef.current = true;
    cancelLeave();
  }, [cancelLeave]);
  const leavePill = React.useCallback(() => {
    pointerInPillRef.current = false;
    scheduleLeave();
  }, [scheduleLeave]);
  const scheduleIntent = React.useEffectEvent((next: HoverTarget) => {
    cancelIntent();
    const intent = {
      target: next,
      timer: setTimeout(() => {
        if (intentRef.current !== intent) return;
        intentRef.current = null;
        const hovered = intent.target;
        if (
          !hovered.span.isConnected ||
          isReviewCardOpen(hovered.span.ownerDocument, hovered.groupId)
        ) {
          return;
        }
        show(hovered);
      }, HOVER_INTENT_DELAY_MS),
    };
    intentRef.current = intent;
  });

  // A review card opened for this change (click, keyboard, or another
  // control) owns its actions, so the pill steps aside once it mounts.
  React.useEffect(() => {
    if (!target) return undefined;
    const { groupId, span } = target;
    const { ownerDocument } = span;
    const view = ownerDocument.defaultView;
    const frame = view?.requestAnimationFrame(() => {
      if (isReviewCardOpen(ownerDocument, groupId)) close();
    });

    return () => {
      if (frame !== undefined) view?.cancelAnimationFrame(frame);
    };
  }, [activeId, close, target]);

  React.useEffect(() => {
    const root = editableRef.current;
    if (!active || !root) {
      suppressedAtRef.current = null;
      return undefined;
    }
    suppressedAtRef.current = null;
    const { ownerDocument } = root;
    const view = ownerDocument.defaultView;

    const suppress = () => {
      suppressedAtRef.current = { ...lastPointerRef.current };
      close();
    };
    const leaveSpans = (event?: PointerEvent) => {
      cancelIntent();
      const ElementCtor = view?.Element ?? Element;
      if (
        event?.relatedTarget instanceof ElementCtor &&
        event.relatedTarget.closest('[data-slot="suggestion-hover-pill"]')
      ) {
        return;
      }
      scheduleLeave();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.buttons !== 0) return;
      const x = event.clientX;
      const y = event.clientY;
      lastPointerRef.current = { x, y };

      const suppressedAt = suppressedAtRef.current;
      if (suppressedAt) {
        if (
          Math.hypot(x - suppressedAt.x, y - suppressedAt.y) <=
          HOVER_RESUME_DISTANCE_PX
        ) {
          return;
        }
        suppressedAtRef.current = null;
      }
      if (ownerDocument.getSelection()?.isCollapsed === false) {
        close();
        return;
      }

      const ElementCtor = view?.Element ?? Element;
      const span =
        event.target instanceof ElementCtor
          ? event.target.closest<HTMLElement>(HOVER_SPAN_SELECTOR)
          : null;
      const groupId =
        span && root.contains(span)
          ? span
              .getAttribute('data-editor-authored-groups')
              ?.trim()
              .split(/\s+/)[0]
          : undefined;

      if (!span || !groupId) {
        leaveSpans();
        return;
      }

      cancelLeave();
      const open = targetRef.current;
      if (open?.groupId === groupId && open.span.isConnected) {
        cancelIntent();
        if (isReviewCardOpen(ownerDocument, groupId)) close();
        return;
      }

      const next = { groupId, span, x, y };
      const pending = intentRef.current;
      if (pending?.target.groupId === groupId) {
        pending.target = next;
        return;
      }

      scheduleIntent(next);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape is not a modifier, so it dismisses here too.
      if (!MODIFIER_KEYS.has(event.key)) suppress();
    };
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && targetRef.current) close();
    };
    const onScroll = () => {
      if (targetRef.current || intentRef.current) close();
    };

    root.addEventListener('pointermove', onPointerMove);
    root.addEventListener('pointerleave', leaveSpans);
    root.addEventListener('pointerdown', suppress);
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('beforeinput', suppress);
    root.addEventListener('compositionstart', suppress);
    ownerDocument.addEventListener('keydown', onDocumentKeyDown);
    view?.addEventListener('scroll', onScroll, {
      capture: true,
      passive: true,
    });

    return () => {
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerleave', leaveSpans);
      root.removeEventListener('pointerdown', suppress);
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('beforeinput', suppress);
      root.removeEventListener('compositionstart', suppress);
      ownerDocument.removeEventListener('keydown', onDocumentKeyDown);
      view?.removeEventListener('scroll', onScroll, { capture: true });
      suppressedAtRef.current = null;
      close();
    };
  }, [active, cancelIntent, cancelLeave, close, editableRef, scheduleLeave]);

  if (!active || !target || !group) return null;

  return (
    <SuggestionHoverPill
      key={group.id}
      group={group}
      onClose={close}
      onPointerEnter={enterPill}
      onPointerLeave={leavePill}
      onPointerMove={enterPill}
      target={target}
    />
  );
}

// Deletions read as muted strikethrough and insertions carry the author tint,
// so adjacent replaced and inserted words never fuse into one colored run.
const SUGGESTED_TEXT =
  '[&_[data-editor-node=text][data-editor-authored-change]:not([data-editor-authored-kind~=delete])]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-suggestion-1)_14%,transparent))] [&_[data-editor-node=text][data-editor-authored-change]:not([data-editor-authored-kind~=delete])]:text-[var(--suggestion-fg,var(--editor-suggestion-1))] [&_[data-editor-node=text][data-editor-authored-change]:not([data-editor-authored-kind~=delete]):hover]:bg-[var(--suggestion-hover,color-mix(in_oklab,var(--editor-suggestion-1)_22%,transparent))] [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:rounded-xs [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:underline [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:decoration-2 [&_[data-editor-node=text][data-editor-authored-kind~=insert]:not([data-editor-authored-kind~=delete])]:underline-offset-2 [&_[data-editor-node=text][data-editor-authored-kind~=insert]+[data-editor-node=text][data-editor-authored-kind~=delete]]:ms-1 [&_[data-editor-node=text][data-editor-authored-kind~=delete]+[data-editor-node=text][data-editor-authored-kind~=insert]]:ms-1 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-1 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-transparent [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-foreground/75 dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-muted-foreground [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:line-through [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-foreground/55 dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-muted-foreground/70 [&_[data-editor-node=text][data-editor-authored-kind~=delete]:hover]:bg-muted/60';
const CHANGED_BLOCK_BAR =
  '[&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:relative [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:pointer-events-none [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:absolute [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:inset-y-1 [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:start-[calc(-1*(0.5rem+var(--editor-indent-start,0px)))] sm:[&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:start-[calc(-1*(2.75rem+var(--editor-indent-start,0px)))] [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:w-0.5 [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:rounded-full [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:bg-[var(--suggestion-fg,var(--editor-suggestion-1))] [&_[data-editor-node=element][data-editor-authored-change]:not([data-editor-inline])]:after:content-[""]';
const LINE_BREAK_PILCROW =
  '[&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:top-[0.55rem] [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:bottom-auto [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:start-[calc(-1*(1.1rem+var(--editor-indent-start,0px)))] sm:[&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:start-[calc(-1*(1.85rem+var(--editor-indent-start,0px)))] [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:w-auto [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:bg-transparent [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:text-xs sm:[&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:text-sm [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:leading-[1.25] [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:font-semibold [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:text-[var(--suggestion-fg,var(--editor-suggestion-1))] [&_[data-editor-node=element][data-editor-authored-change]:is([data-editor-authored-kind~=split],[data-editor-authored-kind~=join]):not([data-editor-inline])]:after:content-["¶"] [&_[data-editor-node=element][data-editor-authored-change][data-editor-authored-kind~=join]:not([data-editor-inline])]:after:line-through';
const WHOLE_TABLE_TINT =
  '[&_:is(td,th)[data-editor-authored-kind~=insert]]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-suggestion-1)_14%,transparent))] [&_tr[data-editor-authored-kind~=insert]>:is(td,th)]:bg-[var(--suggestion-bg,color-mix(in_oklab,var(--editor-suggestion-1)_14%,transparent))] [&_:is(td,th)[data-editor-authored-kind~=delete]]:bg-[color-mix(in_oklab,var(--destructive)_8%,transparent)] [&_:is(td,th)[data-editor-authored-kind~=delete]]:text-foreground/75 dark:[&_:is(td,th)[data-editor-authored-kind~=delete]]:text-muted-foreground [&_:is(td,th)[data-editor-authored-kind~=delete]]:line-through [&_:is(td,th)[data-editor-authored-kind~=delete]]:decoration-foreground/55 dark:[&_:is(td,th)[data-editor-authored-kind~=delete]]:decoration-muted-foreground/70 [&_tr[data-editor-authored-kind~=delete]>:is(td,th)]:bg-[color-mix(in_oklab,var(--destructive)_8%,transparent)] [&_tr[data-editor-authored-kind~=delete]>:is(td,th)]:text-foreground/75 dark:[&_tr[data-editor-authored-kind~=delete]>:is(td,th)]:text-muted-foreground [&_tr[data-editor-authored-kind~=delete]>:is(td,th)]:line-through [&_tr[data-editor-authored-kind~=delete]>:is(td,th)]:decoration-foreground/55 dark:[&_tr[data-editor-authored-kind~=delete]>:is(td,th)]:decoration-muted-foreground/70 [&_tr[data-editor-authored-kind~=delete]:hover>:is(td,th)]:bg-[color-mix(in_oklab,var(--destructive)_13%,transparent)] [&_:is(tr,td,th)[data-editor-node=element]:is([data-editor-authored-kind~=insert],[data-editor-authored-kind~=delete]):not([data-editor-inline],[data-editor-authored-kind~=format])]:after:content-none [&_:is(td,th):is([data-editor-authored-kind~=insert],[data-editor-authored-kind~=delete])_[data-editor-node=element][data-editor-authored-change]:not([data-editor-authored-kind~=split],[data-editor-authored-kind~=join],[data-editor-authored-kind~=format])]:after:content-none';

/**
 * Build the suggestion kit. Hover quick actions are on by default; pass
 * `hoverActions: false` for click-only review.
 */
export function createSuggestionKit({
  hoverActions = true,
}: { hoverActions?: boolean } = {}) {
  function SuggestionSiblings(props: EditableSiblingProps) {
    return (
      <>
        <SuggestionColorStyles {...props} />
        <SuggestionRefusals />
        {hoverActions && <SuggestionHoverActions {...props} />}
      </>
    );
  }

  return [
    AuthoredReactPlugin,
    provide(reactRenderFacet, {
      pluginKey: AuthoredReactPlugin.key,
      render: {
        contentAttributes: {
          className: [
            SUGGESTED_TEXT,
            CHANGED_BLOCK_BAR,
            LINE_BREAK_PILCROW,
            WHOLE_TABLE_TINT,
          ].join(' '),
        },
      },
      type: AuthoredReactPlugin.key,
    }),
    provide(slotFacet, {
      component: SuggestionSiblings,
      name: 'afterEditable',
      pluginKey: AuthoredReactPlugin.key,
    }),
  ] as const;
}

export const SuggestionKit = createSuggestionKit();
