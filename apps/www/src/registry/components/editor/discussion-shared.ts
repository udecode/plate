export const DISCUSSION_MARGIN_MIN_VIEWPORT_WIDTH = 1200;
export const DISCUSSION_MARGIN_MIN_EDITABLE_WIDTH = 900;
export const DISCUSSION_MARGIN_RESERVE_MIN_PX = 320;
export const DISCUSSION_MARGIN_MIN_NATURAL_PADDING_PX = 316;
export const DISCUSSION_MARGIN_SIDE_OFFSET_PX = 44;
export const DISCUSSION_BLOCK_ANCHOR_MAX_EXPAND_PX = 320;
export const DISCUSSION_BLOCK_CLASS =
  'block w-full sm:flex sm:flex-row sm:justify-between sm:@max-[36rem]:block in-data-[editor-paged=true]:flex! in-data-[editor-paged=true]:flex-row in-data-[editor-paged=true]:justify-between';
export const DISCUSSION_BLOCK_TRIGGER_SLOT_CLASS =
  'relative mb-12 flex h-px shrink-0 justify-start select-none empty:hidden sm:start-0 sm:mb-0 sm:block sm:size-0 sm:@max-[36rem]:mb-6 sm:@max-[36rem]:flex sm:@max-[36rem]:size-auto sm:@max-[36rem]:h-px sm:@max-[36rem]:pointer-coarse:mb-12 in-data-[editor-paged=true]:start-0! in-data-[editor-paged=true]:mb-0! in-data-[editor-paged=true]:block! in-data-[editor-paged=true]:size-0!';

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
