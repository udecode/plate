export const DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH = 1200;
export const DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH = 900;
export const DISCUSSION_MARGIN_RESERVE_MIN_PX = 320;
export const DISCUSSION_MARGIN_MIN_NATURAL_PADDING_PX = 316;
export const DISCUSSION_MARGIN_SIDE_OFFSET_PX = 44;
export const DISCUSSION_BLOCK_ANCHOR_MAX_EXPAND_PX = 320;
export const DISCUSSION_BLOCK_CLASS = 'relative block w-full';
export const DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS =
  'relative mb-6 flex h-px shrink-0 justify-start select-none empty:hidden sm:absolute sm:top-0 sm:end-0 sm:mb-0 sm:block sm:size-0 sm:@max-[36rem]:relative sm:@max-[36rem]:end-auto sm:@max-[36rem]:mb-6 sm:@max-[36rem]:flex sm:@max-[36rem]:size-auto sm:@max-[36rem]:h-px sm:@max-[36rem]:pointer-coarse:mb-6 in-data-[editor-paged=true]:absolute! in-data-[editor-paged=true]:top-0 in-data-[editor-paged=true]:end-0! in-data-[editor-paged=true]:mb-0! in-data-[editor-paged=true]:block! in-data-[editor-paged=true]:size-0!';

/** Returns true when a block can host the discussion trigger inline at its trailing text edge. */
export function usesInlineTriggerWidget(
  schema: {
    readonly nodes: Readonly<
      Record<
        string,
        {
          readonly content?: string;
          readonly inline?: boolean;
          readonly void?: boolean;
        }
      >
    >;
  },
  node: unknown
): boolean {
  if (
    !node ||
    typeof node !== 'object' ||
    !('type' in node) ||
    typeof node.type !== 'string' ||
    !('children' in node) ||
    !Array.isArray(node.children)
  ) {
    return false;
  }
  const spec = schema.nodes[node.type];
  if (
    !spec ||
    spec.inline ||
    spec.void ||
    !/\b(?:text|inline)\b/.test(spec.content ?? 'text')
  ) {
    return false;
  }
  const lastChild = node.children.at(-1);
  if (
    !lastChild ||
    typeof lastChild !== 'object' ||
    !('text' in lastChild) ||
    typeof lastChild.text !== 'string'
  ) {
    return false;
  }
  return lastChild.text.length > 0 || node.children.length === 1;
}

const MAX_TRIGGER_LINE_CENTER_OFFSET_PX = 48;

/**
 * Computes the unscaled vertical offset needed on the side-margin trigger slot
 * so the badge aligns with the block's first line rather than its top margin.
 */
export function resolveDiscussionBlockTriggerOffset(
  discussionBlock: HTMLElement,
  trigger: HTMLElement
): number {
  const view = discussionBlock.ownerDocument.defaultView;
  if (!view) return 0;

  const slot = trigger.parentElement;
  const isSideMargin =
    view.getComputedStyle(discussionBlock).display === 'flex' ||
    (slot !== null && view.getComputedStyle(slot).position === 'absolute');

  if (!isSideMargin) return 0;

  const contentWrap = discussionBlock.firstElementChild;
  const blockEl =
    contentWrap?.querySelector<HTMLElement>(ENCLOSING_BLOCK_SELECTOR) ??
    (contentWrap?.firstElementChild instanceof HTMLElement
      ? contentWrap.firstElementChild
      : null);

  if (!blockEl) return 0;

  const blockRect = discussionBlock.getBoundingClientRect();
  const elemRect = blockEl.getBoundingClientRect();
  const scale =
    discussionBlock.offsetHeight > 0 && blockRect.height > 0
      ? blockRect.height / discussionBlock.offsetHeight
      : 1;
  const elemTopOffset = scale > 0 ? (elemRect.top - blockRect.top) / scale : 0;
  const elemStyle = view.getComputedStyle(blockEl);
  const paddingTop = Number.parseFloat(elemStyle.paddingTop) || 0;
  const fontSize = Number.parseFloat(elemStyle.fontSize) || 0;
  const parsedLineHeight = Number.parseFloat(elemStyle.lineHeight);
  const lineHeight = Number.isFinite(parsedLineHeight)
    ? parsedLineHeight
    : fontSize * 1.25;
  const badgeHeight =
    trigger.offsetHeight ||
    (scale > 0 ? trigger.getBoundingClientRect().height / scale : 0) ||
    24;
  const lineCenterOffset =
    lineHeight > badgeHeight
      ? Math.min(
          MAX_TRIGGER_LINE_CENTER_OFFSET_PX,
          (lineHeight - badgeHeight) / 2
        )
      : 0;
  const buttonMarginTop =
    Number.parseFloat(view.getComputedStyle(trigger).marginTop) || 0;

  return Math.max(
    0,
    Math.round(elemTopOffset + paddingTop + lineCenterOffset - buttonMarginTop)
  );
}

/**
 * Keeps a block discussion trigger's margin slot vertically aligned with its
 * block's first line across resizes, block type swaps, and spacing edits.
 */
export function attachDiscussionBlockTriggerOffset(
  trigger: HTMLElement
): () => void {
  const slot = trigger.parentElement;
  const discussionBlock = trigger.closest<HTMLElement>(
    '[data-slot="discussion-block"]'
  );

  if (!slot || !discussionBlock) return () => {};

  const contentWrap = discussionBlock.firstElementChild;
  let observedBlockEl: HTMLElement | null = null;
  let mutationObserver: MutationObserver | null = null;

  const observeCurrentBlock = () => {
    if (!mutationObserver || !contentWrap) return;
    const nextBlockEl =
      contentWrap.querySelector<HTMLElement>(ENCLOSING_BLOCK_SELECTOR) ??
      (contentWrap.firstElementChild instanceof HTMLElement
        ? contentWrap.firstElementChild
        : null);

    if (nextBlockEl && nextBlockEl !== observedBlockEl) {
      observedBlockEl = nextBlockEl;
      mutationObserver.observe(nextBlockEl, {
        attributeFilter: ['class', 'style'],
        attributes: true,
      });
    }
  };

  const syncOffset = () => {
    observeCurrentBlock();
    const nextOffset = resolveDiscussionBlockTriggerOffset(
      discussionBlock,
      trigger
    );
    const nextTop = nextOffset > 0 ? `${nextOffset}px` : '';

    if (slot.style.top !== nextTop) {
      slot.style.top = nextTop;
    }
  };

  const view = discussionBlock.ownerDocument.defaultView;
  const resizeObserver =
    typeof view?.ResizeObserver === 'function'
      ? new view.ResizeObserver(syncOffset)
      : null;
  resizeObserver?.observe(discussionBlock);

  mutationObserver =
    typeof view?.MutationObserver === 'function'
      ? new view.MutationObserver(syncOffset)
      : null;

  if (mutationObserver && contentWrap) {
    mutationObserver.observe(contentWrap, { childList: true });
  }

  syncOffset();

  return () => {
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    slot.style.removeProperty('top');
  };
}

const ENCLOSING_BLOCK_SELECTOR =
  '[data-editor-node="element"]:not([data-editor-inline])';

const isPaintedRect = (
  rect: Readonly<{ height: number; width: number }> | null | undefined
): rect is DOMRectReadOnly =>
  Boolean(rect && (rect.height > 0 || rect.width > 0));

const resolveEnclosingBlockElement = (
  node: Node | null | undefined,
  fallback: Element | null | undefined
): Element | null => {
  const element =
    node && 'nodeType' in node
      ? node.nodeType === 1
        ? (node as Element)
        : node.parentElement
      : null;

  return element?.closest(ENCLOSING_BLOCK_SELECTOR) ?? fallback ?? null;
};

/**
 * Reads the vertical bounds of the enclosing block element(s) for a DOM range
 * so bottom-anchored comment popovers clear every line of the commented block.
 */
export function resolveEnclosingBlockBounds(
  domRange: globalThis.Range | null | undefined,
  fallbacks?: Readonly<{
    endFallback?: Element | null;
    startFallback?: Element | null;
  }>
): Readonly<{ bottom: number; top: number }> | null {
  const startBlock = resolveEnclosingBlockElement(
    domRange?.startContainer,
    fallbacks?.startFallback
  );
  const endBlock = resolveEnclosingBlockElement(
    domRange?.endContainer,
    fallbacks?.endFallback ?? startBlock
  );
  const startRect = startBlock?.getBoundingClientRect();
  const endRect =
    endBlock && endBlock !== startBlock
      ? endBlock.getBoundingClientRect()
      : startRect;
  const paintedStart = isPaintedRect(startRect) ? startRect : null;
  const paintedEnd = isPaintedRect(endRect) ? endRect : null;
  const fallbackRect = paintedStart ?? paintedEnd;

  if (!fallbackRect) return null;

  const top =
    paintedStart && paintedEnd
      ? Math.min(paintedStart.top, paintedEnd.top)
      : fallbackRect.top;
  const bottom =
    paintedStart && paintedEnd
      ? Math.max(paintedStart.bottom, paintedEnd.bottom)
      : fallbackRect.bottom;

  return bottom > top ? { bottom, top } : null;
}

/**
 * Expands inline range rects vertically to the enclosing block's top/bottom
 * edges (capped for tall multi-screen blocks) while preserving the selection's
 * horizontal span so bottom/top popovers never occlude sibling lines.
 */
export function anchorRectsToEnclosingBlock(
  rangeRects: readonly DOMRectReadOnly[],
  blockBounds: Readonly<{ bottom: number; top: number }> | null,
  view?: (Window & typeof globalThis) | null
): readonly DOMRectReadOnly[] {
  if (rangeRects.length === 0 || !blockBounds) return rangeRects;

  let { bottom, left, right, top } = rangeRects[0];

  for (let i = 1; i < rangeRects.length; i += 1) {
    const rect = rangeRects[i];
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
  }

  const { bottom: blockBottom, top: blockTop } = blockBounds;

  if (
    !Number.isFinite(blockTop) ||
    !Number.isFinite(blockBottom) ||
    blockBottom <= blockTop
  ) {
    return rangeRects;
  }

  const nextBottom =
    blockBottom > bottom &&
    blockBottom - bottom <= DISCUSSION_BLOCK_ANCHOR_MAX_EXPAND_PX
      ? blockBottom
      : bottom;
  const nextTop =
    blockTop < top && top - blockTop <= DISCUSSION_BLOCK_ANCHOR_MAX_EXPAND_PX
      ? blockTop
      : top;

  if (nextTop === top && nextBottom === bottom) return rangeRects;

  const Rect = view?.DOMRectReadOnly ?? globalThis.DOMRectReadOnly;
  const init = {
    height: nextBottom - nextTop,
    width: right - left,
    x: left,
    y: nextTop,
  };

  return [
    Rect?.fromRect
      ? Rect.fromRect(init)
      : {
          ...init,
          bottom: nextBottom,
          left,
          right,
          top: nextTop,
          toJSON: () => ({
            ...init,
            bottom: nextBottom,
            left,
            right,
            top: nextTop,
          }),
        },
  ];
}

export const DISCUSSION_MARGIN_EXCLUDED_VARIANTS =
  ':not([data-variant="comment"]):not([data-variant="fullWidth"]):not([data-variant="select"]):not([data-variant="ai"]):not([data-variant="aiChat"]):not([data-variant="none"])';

/** Whether an editor variant may reserve right margin space for desktop discussions. */
export const isDiscussionMarginVariantEligible = (
  variant: string | undefined
) => variant === undefined || variant === 'default' || variant === 'demo';

/**
 * Syncs an explicit host state attribute on the editable's parent container and
 * nearest `[data-document-surface]` ancestor to avoid universal ancestor selectors.
 */
export const syncDiscussionHostAttr = (
  editable: HTMLElement | null | undefined,
  attrName: string,
  active: boolean
): (() => void) => {
  if (!editable) return () => {};
  const parent = editable.parentElement;
  const surface = editable.closest<HTMLElement>('[data-document-surface]');
  const targets =
    surface && surface !== parent
      ? [parent, surface].filter((t): t is HTMLElement => t !== null)
      : parent
        ? [parent]
        : [];
  for (const target of targets) {
    if (active) target.setAttribute(attrName, 'true');
    else target.removeAttribute(attrName);
  }
  return () => {
    for (const target of targets) target.removeAttribute(attrName);
  };
};

/**
 * Builds the pageless desktop margin-reservation stylesheet shared by
 * `DiscussionPopover` and `FloatingDiscussion`.
 */
export const buildDiscussionMarginStyle = (
  hostAttr: string,
  excludeDescendantSelector: string
) => `
[data-document-surface]:not([data-editor-paged])[${hostAttr}="true"] > [data-node-selection-start],
[data-document-surface]:not([data-editor-paged])[${hostAttr}="true"] [data-document-column-align],
[${hostAttr}="true"] [data-editor="true"][data-variant="default"]:not(${excludeDescendantSelector} *):not([data-editor-paged]):not([data-editor-paged] *),
[${hostAttr}="true"] [data-editor="true"][data-variant="demo"]:not(${excludeDescendantSelector} *):not([data-editor-paged]):not([data-editor-paged] *),
[${hostAttr}="true"] > [contenteditable="true"]${DISCUSSION_MARGIN_EXCLUDED_VARIANTS}:not([data-editor-paged]):not([data-editor-paged] *) {
  padding-inline-start: max(64px, calc(100% - 700px - max(${DISCUSSION_MARGIN_RESERVE_MIN_PX}px, calc(50% - 350px)))) !important;
  padding-inline-end: max(${DISCUSSION_MARGIN_RESERVE_MIN_PX}px, calc(50% - 350px)) !important;
}`;

/**
 * Builds the pending-comment inactive selection highlight stylesheet shared by
 * `DiscussionPopover` and `FloatingDiscussion`.
 */
export const buildDiscussionPendingStyle = (
  hostAttr: string,
  excludeDescendantSelector: string
) => `
[${hostAttr}="true"] [data-editor="true"]:not([data-variant="comment"]):not(${excludeDescendantSelector} *) [data-editor-inactive-selection] {
  border-bottom: 2px solid color-mix(in oklab, var(--color-highlight) 85%, transparent);
  background-color: color-mix(in oklab, var(--color-highlight) 35%, transparent);
}`;

export type PendingChangeTargetThread = Readonly<{
  target: Readonly<{
    id: string;
    incarnation?: string;
    members?: ReadonlyArray<
      Readonly<{ id: string; incarnations?: readonly string[] }>
    >;
    type: 'change';
  }>;
}>;

export type PendingChangeAttachmentLike =
  | Readonly<{
      activeChangeId?: string | null;
      groupId?: string | null;
      locations?: ReadonlyArray<Readonly<{ changeId: string }>>;
      status: string;
      type: 'change';
    }>
  | Readonly<{ type: string }>
  | null
  | undefined;

export type PendingChangeAuthoredRead = Readonly<{
  groupOf: (changeId: string) => Readonly<{ id: string }> | null | undefined;
  outcome?: (id: string, incarnation?: string) => string | null | undefined;
}>;

/**
 * Collects direct group IDs and candidate pending change IDs for a change-targeted
 * comment thread, preserving split-group `target.members` with pending outcomes.
 */
export function collectPendingChangeThreadTargets(
  thread: PendingChangeTargetThread,
  attachment: PendingChangeAttachmentLike,
  authoredRead?: Pick<PendingChangeAuthoredRead, 'outcome'> | null
): Readonly<{ changeIds: readonly string[]; groupIds: readonly string[] }> {
  if (
    !attachment ||
    attachment.type !== 'change' ||
    !('status' in attachment) ||
    attachment.status !== 'pending'
  ) {
    return { changeIds: [], groupIds: [] };
  }

  const groupIds = new Set<string>();
  const changeIds = new Set<string>();

  if ('groupId' in attachment && typeof attachment.groupId === 'string') {
    groupIds.add(attachment.groupId);
  }

  const locations =
    'locations' in attachment && Array.isArray(attachment.locations)
      ? attachment.locations
      : [];
  for (const location of locations) {
    changeIds.add(location.changeId);
  }

  if (locations.length === 0) {
    if (
      'activeChangeId' in attachment &&
      typeof attachment.activeChangeId === 'string'
    ) {
      changeIds.add(attachment.activeChangeId);
    }

    const members =
      thread.target.members && thread.target.members.length > 0
        ? thread.target.members
        : [
            {
              id: thread.target.id,
              ...(thread.target.incarnation !== undefined
                ? { incarnations: [thread.target.incarnation] }
                : {}),
            },
          ];

    for (const member of members) {
      if (authoredRead?.outcome) {
        const incarnations =
          member.incarnations && member.incarnations.length > 0
            ? member.incarnations
            : [undefined];
        if (
          incarnations.some(
            (incarnation) =>
              authoredRead.outcome?.(member.id, incarnation) === 'pending'
          )
        ) {
          changeIds.add(member.id);
        }
      } else {
        changeIds.add(member.id);
      }
    }
  }

  return { changeIds: [...changeIds], groupIds: [...groupIds] };
}

/** Resolves all live authored suggestion group IDs linked to a pending change thread. */
export function resolvePendingChangeThreadGroupIds(
  thread: PendingChangeTargetThread,
  attachment: PendingChangeAttachmentLike,
  authoredRead: PendingChangeAuthoredRead
): readonly string[] {
  const { changeIds, groupIds } = collectPendingChangeThreadTargets(
    thread,
    attachment,
    authoredRead
  );
  const resolved = new Set<string>(groupIds);

  for (const changeId of changeIds) {
    const groupId = authoredRead.groupOf(changeId)?.id;
    if (groupId) resolved.add(groupId);
  }

  return [...resolved];
}

export type DiscussionBlockBadgeInfo = Readonly<{
  ariaLabel: string;
  icon: 'comment' | 'suggestion';
  title: string;
  totalCount: number;
}>;

/**
 * Derives the consistent block discussion badge icon, total item count, ARIA
 * label, and Edit/Diff tooltip so Edit and Diff views stay aligned.
 */
export function resolveDiscussionBlockBadge({
  cards,
  diffCommentsOnly,
  hasCardThreads = false,
  isActive,
  visibleComments,
}: Readonly<{
  cards: number;
  diffCommentsOnly: boolean;
  hasCardThreads?: boolean;
  isActive: boolean;
  visibleComments: number;
}>): DiscussionBlockBadgeInfo | null {
  const totalCount = visibleComments + cards;
  if (totalCount === 0) return null;

  const hasComments = visibleComments > 0;
  const itemLabel = totalCount === 1 ? 'item' : 'items';
  const commentLabel = visibleComments === 1 ? 'comment' : 'comments';
  const suggestionLabel = cards === 1 ? 'suggestion' : 'suggestions';
  const title =
    hasComments && cards > 0
      ? `${visibleComments} ${commentLabel}, ${cards} ${suggestionLabel}`
      : hasComments && diffCommentsOnly
        ? `${visibleComments} ${commentLabel} (changes shown inline)`
        : hasComments
          ? `${visibleComments} ${commentLabel}`
          : `${cards} ${suggestionLabel}`;

  return {
    ariaLabel: `${isActive ? 'Close' : 'Open'} ${totalCount} discussion ${itemLabel} for this block`,
    icon: hasComments || hasCardThreads ? 'comment' : 'suggestion',
    title,
    totalCount,
  };
}

/** Resolves the first DOM range carrying `id` inside `host`. */
export function resolveSuggestionDOMRange(host: HTMLElement, id: string) {
  const el = host.querySelector(`[data-suggestion~="${CSS.escape(id)}"]`);
  if (!el) return null;
  const range = host.ownerDocument.createRange();
  range.selectNodeContents(el);
  return range;
}

/** Resolves every rendered client rect and trailing element for a suggestion group. */
export function resolveSuggestionDOMRects(host: HTMLElement, id: string) {
  const els = Array.from(
    host.querySelectorAll<HTMLElement>(`[data-suggestion~="${CSS.escape(id)}"]`)
  );
  const rects = els
    .flatMap((el) => [...el.getClientRects()])
    .filter((rect) => rect.width || rect.height);
  return { lastEl: els.at(-1) ?? null, rects };
}

/** Filters non-empty client rects from a DOM range. */
export const nonEmptyClientRects = (dom: Range | null | undefined) =>
  dom ? [...dom.getClientRects()].filter((r) => r.width || r.height) : [];

export const normDiscussionRoot = (
  root: string | undefined
): string | undefined => (root === 'main' ? undefined : root);

export const discussionRangeStart = <P extends { pos: number }>(r: {
  anchor: P;
  focus: P;
}): P => (r.anchor.pos <= r.focus.pos ? r.anchor : r.focus);

export const discussionRangeEnd = <P extends { pos: number }>(r: {
  anchor: P;
  focus: P;
}): P => (r.anchor.pos <= r.focus.pos ? r.focus : r.anchor);
