import {
  blockOf,
  type Editor,
  hasPlugin,
  type NodeKey,
  type Reader,
  type Span,
} from 'platejs';
import {
  type AuthoredChange,
  authoredChange,
  authoredChanges,
  authoredOutcome,
  type AuthoredPlugin,
  authoredRanges,
  authoredView as readAuthoredView,
} from 'platejs/authored';
import {
  type CommentsPlugin,
  commentsAttachment,
  commentsGetSnapshot,
  commentsGetThreads,
  commentsPendingRange,
  type PendingComment,
} from 'platejs/comments';
import { resolveDOMNode } from 'platejs/dom';
import {
  measureRangeAnchors,
  type RangeAnchorGeometry,
  type RangeAnchorTarget,
  readContainerFrame,
} from 'platejs/react';

import { resolvePendingChangeThreadGroupIds } from '@/registry/components/editor/discussion-shared';

export type FloatingDiscussionCardAnchor = Readonly<{
  anchorTop: number;
  cardHeight: number;
  id: string;
  isActive?: boolean;
}>;

export type FloatingDiscussionCardPosition = Readonly<{
  id: string;
  top: number;
}>;

export type FloatingDiscussionPluginRef = typeof CommentsPlugin;

export type FloatingDiscussionColumnMetrics = Readonly<{
  containerClientWidth?: number;
  editableOffsetLeft: number;
  editableOffsetWidth: number;
  editablePaddingRight: number;
  isPaged: boolean;
  sheetRightPx?: number;
}>;

export type FloatingDiscussionColumnLayout =
  | Readonly<{
      left: number;
      visible: true;
      width: number;
    }>
  | Readonly<{
      left: null;
      visible: false;
      width: 0;
    }>;

export type FloatingDiscussionItem =
  | Readonly<{ id: string; kind: 'comment'; range: Span }>
  | Readonly<{
      group: AuthoredChange;
      id: string;
      kind: 'suggestion';
      range: Span;
      threadIds: readonly string[];
    }>
  | Readonly<{
      id: typeof FLOATING_DISCUSSION_PENDING_ID;
      kind: 'pending';
      pending: PendingComment;
      range: Span;
    }>;

export const FLOATING_DISCUSSION_PENDING_ID = 'floating-discussion-pending';
export const FLOATING_DISCUSSION_EXPANDED_WIDTH = 288;
export const FLOATING_DISCUSSION_MIN_EXPANDED_WIDTH = 248;
export const FLOATING_DISCUSSION_DEFAULT_GAP = 12;
export const FLOATING_DISCUSSION_DEFAULT_ANCHOR_OFFSET = 30;

const PAGELESS_MIN_GAP = 16;
const PAGELESS_MARGIN_GAP = 32;
const PAGELESS_RIGHT_INSET = 12;
const PAGELESS_MIN_MARGIN_WIDTH =
  FLOATING_DISCUSSION_MIN_EXPANDED_WIDTH +
  PAGELESS_MIN_GAP +
  PAGELESS_RIGHT_INSET;
const PAGED_MARGIN_GAP = 16;

// Subtract each card's packed offset. Non-overlap is now a monotone
// least-squares fit, with the active card fixed between the two halves.
function layoutMarginCards(
  cards: readonly FloatingDiscussionCardAnchor[],
  {
    gap,
    minY,
    maxY,
    activeIndex,
  }: { gap: number; minY: number; maxY: number; activeIndex: number }
) {
  let total = 0;
  const offsets = cards.map(({ cardHeight }) => {
    const offset = total;
    total += cardHeight + gap;
    return offset;
  });
  // When the column is too short, keep its top and let the bottom scroll.
  const ceiling = Math.max(minY, maxY - total + gap);
  const desired = cards.map((card, i) => card.anchorTop - offsets[i]);
  const pin = Math.max(minY, Math.min(ceiling, desired[activeIndex]));
  const result = offsets.slice();
  function fit(start: number, end: number, low: number, high: number) {
    const stack: Array<{ count: number; sum: number }> = [];
    for (let i = start; i < end; i++) {
      const pool = { count: 1, sum: desired[i] };
      while (stack.length) {
        const prev = stack.at(-1);
        if (!prev || prev.sum * pool.count <= pool.sum * prev.count) break;
        pool.sum += prev.sum;
        pool.count += prev.count;
        stack.pop();
      }
      stack.push(pool);
    }
    let index = start;
    for (const { count, sum } of stack) {
      const y = Math.max(low, Math.min(high, sum / count));
      for (let i = 0; i < count; i++) result[index + i] += y;
      index += count;
    }
  }
  fit(0, activeIndex, minY, pin);
  result[activeIndex] += pin;
  fit(activeIndex + 1, cards.length, pin, ceiling);
  return result;
}

/**
 * Computes collision-free vertical positions for wide-screen margin comment
 * and suggestion cards, pinning the active thread closest to its anchor line
 * while pushing surrounding cards outward with a fixed vertical gap.
 */
export function computeFloatingDiscussionPositions(
  anchors: readonly FloatingDiscussionCardAnchor[],
  gapPx = FLOATING_DISCUSSION_DEFAULT_GAP,
  options?: Readonly<{
    clampTop?: boolean;
    /** Lowest top a card may take, such as below a control over the column. */
    minTop?: number;
    preserveOrder?: boolean;
  }>
): FloatingDiscussionCardPosition[] {
  if (anchors.length === 0) return [];

  const minTop = Math.max(0, options?.minTop ?? 0);
  const sorted = options?.preserveOrder
    ? anchors
    : [...anchors].sort((a, b) => a.anchorTop - b.anchorTop);
  const tops = layoutMarginCards(sorted, {
    gap: gapPx,
    minY: options?.clampTop === false ? -Infinity : minTop,
    maxY: Infinity,
    activeIndex: Math.max(
      0,
      sorted.findIndex((card) => card.isActive)
    ),
  });

  return sorted.map((card, idx) => ({
    id: card.id,
    top: tops[idx],
  }));
}

/**
 * Resolves wide-screen margin column visibility, left offset, and card width
 * across both Pageless and Paged (`data-editor-paged`) layouts.
 */
export function resolveFloatingDiscussionColumn(
  metrics: FloatingDiscussionColumnMetrics
): FloatingDiscussionColumnLayout {
  if (metrics.isPaged) {
    if (
      typeof metrics.containerClientWidth !== 'number' ||
      typeof metrics.sheetRightPx !== 'number' ||
      !Number.isFinite(metrics.containerClientWidth) ||
      !Number.isFinite(metrics.sheetRightPx)
    ) {
      return { left: null, visible: false, width: 0 };
    }
    const availableRight = metrics.containerClientWidth - metrics.sheetRightPx;
    if (
      availableRight <
      FLOATING_DISCUSSION_MIN_EXPANDED_WIDTH + PAGED_MARGIN_GAP
    ) {
      return { left: null, visible: false, width: 0 };
    }
    return {
      left: Math.round(metrics.sheetRightPx + PAGED_MARGIN_GAP),
      visible: true,
      width: Math.min(
        FLOATING_DISCUSSION_EXPANDED_WIDTH,
        Math.max(
          FLOATING_DISCUSSION_MIN_EXPANDED_WIDTH,
          Math.floor(availableRight - PAGED_MARGIN_GAP - 8)
        )
      ),
    };
  }

  if (
    !Number.isFinite(metrics.editablePaddingRight) ||
    metrics.editablePaddingRight < PAGELESS_MIN_MARGIN_WIDTH
  ) {
    return { left: null, visible: false, width: 0 };
  }

  const width = Math.min(
    FLOATING_DISCUSSION_EXPANDED_WIDTH,
    Math.max(
      FLOATING_DISCUSSION_MIN_EXPANDED_WIDTH,
      Math.floor(
        metrics.editablePaddingRight - PAGELESS_MIN_GAP - PAGELESS_RIGHT_INSET
      )
    )
  );
  const gap = Math.max(
    PAGELESS_MIN_GAP,
    Math.min(
      PAGELESS_MARGIN_GAP,
      metrics.editablePaddingRight - width - PAGELESS_RIGHT_INSET
    )
  );

  return {
    left: Math.round(
      metrics.editableOffsetLeft +
        metrics.editableOffsetWidth -
        metrics.editablePaddingRight +
        gap
    ),
    visible: true,
    width,
  };
}

/**
 * Computes the zoom ratio applied to a mounted editable container via
 * `readContainerFrame`, falling back safely to `1` when unmeasured.
 */
export function resolveFloatingDiscussionZoom(element: HTMLElement): number {
  const frame = readContainerFrame(element);
  if (frame && Number.isFinite(frame.scaleY) && frame.scaleY > 0.05) {
    return frame.scaleY;
  }
  if (element.offsetWidth <= 0) return 1;
  const ratio = element.getBoundingClientRect().width / element.offsetWidth;
  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
}

export type FloatingDiscussionDomEditorLike = Readonly<{
  api: Readonly<{
    dom: Readonly<{
      resolveDOMRange: (range: Span) => globalThis.Range | null;
    }>;
  }>;
}>;

const isPaintedRect = (
  rect: Readonly<{ height: number; width: number }> | null | undefined
): rect is Readonly<{ height: number; top: number; width: number }> =>
  Boolean(rect && (rect.height > 0 || rect.width > 0));

const anchorTopFromRangeGeometry = (
  geometry: RangeAnchorGeometry | null | undefined,
  originTop: number,
  zoom: number,
  anchorOffset: number,
  hasContainer: boolean
): number | null => {
  if (!geometry) return null;

  if (hasContainer) {
    const relative =
      geometry.relativeRects?.find(isPaintedRect) ??
      (isPaintedRect(geometry.relativeRect) ? geometry.relativeRect : null);
    if (relative) {
      return Math.max(relative.top - anchorOffset, 0);
    }
  }

  const viewport =
    geometry.rects.find(isPaintedRect) ??
    (isPaintedRect(geometry.viewportRect) ? geometry.viewportRect : null);
  if (!viewport) return null;

  return Math.max((viewport.top - originTop) / zoom - anchorOffset, 0);
};

export type MeasureFloatingDiscussionAnchorsOptions = Readonly<{
  anchorOffsetPx?: number;
  authoredPlugin?: typeof AuthoredPlugin;
  container?: HTMLElement | null;
  editable?: HTMLElement | null;
  originTop?: number;
  zoom?: number;
}>;

/**
 * Measures vertical anchor tops for all floating discussion items in a single
 * batched `#22` `measureRangeAnchors` read (sharing one container frame),
 * falling back to `authoredViewBlocks` when preview hides a range
 * and to the item's top-level block when a range paints no box.
 */
export function measureFloatingDiscussionAnchorTops(
  editor: Editor,
  items: readonly FloatingDiscussionItem[],
  options?: MeasureFloatingDiscussionAnchorsOptions
): ReadonlyMap<string, number> {
  const tops = new Map<string, number>();
  if (items.length === 0) return tops;

  const container = options?.container ?? null;
  const editable = options?.editable ?? null;
  const frame = container ? readContainerFrame(container) : null;
  const anchorOffset =
    options?.anchorOffsetPx ?? FLOATING_DISCUSSION_DEFAULT_ANCHOR_OFFSET;
  const originTop =
    options?.originTop ??
    frame?.paddingOriginTop ??
    container?.getBoundingClientRect().top ??
    0;
  const zoom =
    options?.zoom && Number.isFinite(options.zoom) && options.zoom > 0.05
      ? options.zoom
      : frame && Number.isFinite(frame.scaleY) && frame.scaleY > 0.05
        ? frame.scaleY
        : 1;

  const targetList: RangeAnchorTarget[] = items.map((item) => ({
    kind: 'range',
    range: item.range,
  }));

  const measuredList = measureRangeAnchors(editor, targetList, {
    container,
    editable,
  });

  const hasAuthored = Boolean(
    options?.authoredPlugin && hasPlugin(editor, options.authoredPlugin)
  );
  const authoredView = hasAuthored ? readAuthoredView(editor) : null;
  const inPreview =
    authoredView !== null &&
    (authoredView.mode === 'accepted' || authoredView.mode === 'original');

  const previewTargetIds: string[] = [];
  const previewTargets: RangeAnchorTarget[] = [];
  const fallbackBlockKeys = new Map<string, NodeKey>();

  items.forEach((item, index) => {
    const top = anchorTopFromRangeGeometry(
      measuredList[index],
      originTop,
      zoom,
      anchorOffset,
      Boolean(frame)
    );
    if (top !== null) {
      tops.set(item.id, top);
      return;
    }

    if (hasAuthored && item.kind === 'suggestion') {
      const ranges = authoredRanges(editor, item.id);
      if (ranges.length > 0) {
        previewTargetIds.push(item.id);
        previewTargets.push({ kind: 'range', range: ranges[0] });
        const blk = blockOf(editor, ranges[0].anchor);
        if (blk) fallbackBlockKeys.set(item.id, blk.key);
        return;
      }
      if (inPreview) return;
    }

    const start = rangeStart(item.range);
    const blk = blockOf(editor, start);
    if (blk) fallbackBlockKeys.set(item.id, blk.key);
  });

  if (previewTargets.length > 0) {
    const previewMeasured = measureRangeAnchors(editor, previewTargets, {
      container,
      editable,
    });
    previewMeasured.forEach((geometry, index) => {
      const id = previewTargetIds[index];
      const top = anchorTopFromRangeGeometry(
        geometry,
        originTop,
        zoom,
        anchorOffset,
        Boolean(frame)
      );
      if (top !== null) {
        tops.set(id, top);
        fallbackBlockKeys.delete(id);
      }
    });
  }

  for (const [id, key] of fallbackBlockKeys) {
    if (!key) continue;
    const node = resolveDOMNode(editor, key);
    if (!node) continue;
    const rawRect = node.getBoundingClientRect();
    if (!isPaintedRect(rawRect)) continue;
    const top = frame
      ? Math.max(
          (rawRect.top - frame.paddingOriginTop) / zoom - anchorOffset,
          0
        )
      : Math.max((rawRect.top - originTop) / zoom - anchorOffset, 0);
    tops.set(id, top);
  }

  return tops;
}

const escapeCssAttrValue = (value: string): string => {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  let out = '';
  for (const ch of value) {
    if (/^[A-Za-z0-9_-]$/.test(ch)) {
      out += ch;
    } else {
      const cp = ch.codePointAt(0) ?? 0;
      out += `\\${cp.toString(16)} `;
    }
  }
  return out;
};

/**
 * Builds a `CSS.escape`-safe bidirectional hover highlight rule for a margin
 * comment or authored-suggestion card.
 */
export function buildFloatingDiscussionHoverRule(
  item: Readonly<{ id: string; kind: 'comment' | 'pending' | 'suggestion' }>
): string | null {
  if (item.kind === 'pending' || item.id.length === 0) return null;
  const escaped = escapeCssAttrValue(item.id);

  if (item.kind === 'comment') {
    return `[data-comment-id="${escaped}"]{border-bottom-color:var(--color-highlight)!important;background-color:color-mix(in oklab,var(--color-highlight) 30%,transparent)!important}`;
  }
  return `[data-suggestion~="${escaped}"]{--suggestion-bg:var(--suggestion-hover)!important}`;
}

export type FloatingDiscussionCommentsApi = Readonly<{
  attachment: (id: string) =>
    | Readonly<{ range: Span; status: 'attached'; type: 'range' }>
    | Readonly<{
        activeChangeId?: string | null;
        groupId?: string | null;
        locations?: ReadonlyArray<Readonly<{ changeId: string; range: Span }>>;
        status: string;
        type: 'change';
      }>
    | Readonly<{ status: string; type: string }>
    | null;
  getSnapshot: () => Readonly<{
    pending: PendingComment | null;
    visibleThreadIds: readonly string[];
  }>;
  getThreads: () => ReadonlyArray<
    Readonly<{
      id: string;
      resolution: unknown;
      target:
        | Readonly<{ type: 'range' }>
        | Readonly<{
            id: string;
            incarnation?: string;
            members?: ReadonlyArray<
              Readonly<{ id: string; incarnations?: readonly string[] }>
            >;
            type: 'change';
          }>;
    }>
  >;
  pendingRange: () => Span | null;
}>;

export type FloatingDiscussionAuthoredRead = Readonly<{
  changes: () => readonly AuthoredChange[];
  groupOf: (changeId: string) => AuthoredChange | null | undefined;
  outcome?: (id: string, incarnation?: string) => string | null | undefined;
}>;

export type FloatingDiscussionEditorLike = Reader;

export type ReadFloatingDiscussionItemsOptions = Readonly<{
  authoredPlugin?: typeof AuthoredPlugin;
  commentsPlugin: typeof CommentsPlugin;
  includeSuggestions?: boolean;
  visibleThreadIds?: readonly string[];
}>;

const compareSinglePoint = (a: Span['anchor'], b: Span['anchor']): number => {
  const rootA = a.root ?? '';
  const rootB = b.root ?? '';
  if (rootA !== rootB) return rootA < rootB ? -1 : 1;
  return a.pos - b.pos;
};

const rangeStart = (range: Span): Span['anchor'] =>
  compareSinglePoint(range.anchor, range.focus) <= 0
    ? range.anchor
    : range.focus;

/**
 * Collects unresolved margin discussion cards in canonical document order:
 * visible range comments, split-group-aware authored suggestion groups with
 * deduplicated linked thread IDs, and any active pending composer.
 */
export function readFloatingDiscussionItems(
  editor: FloatingDiscussionEditorLike,
  options: ReadFloatingDiscussionItemsOptions
): readonly FloatingDiscussionItem[] {
  if (!hasPlugin(editor, options.commentsPlugin)) return [];

  const ed = editor as Editor;
  const snapshot = commentsGetSnapshot(ed);
  const visible = new Set(
    options.visibleThreadIds ?? snapshot.visibleThreadIds
  );
  const groupThreads = new Map<string, Set<string>>();
  const items: FloatingDiscussionItem[] = [];

  const hasAuthored = Boolean(
    options.includeSuggestions &&
    options.authoredPlugin &&
    hasPlugin(editor, options.authoredPlugin)
  );
  const authoredAdapter = hasAuthored
    ? {
        groupOf: (changeId: string) => authoredChange(ed, changeId),
        outcome: (id: string) => authoredOutcome(ed, id),
      }
    : null;

  for (const thread of commentsGetThreads(ed)) {
    if (thread.resolution) continue;

    if (thread.target.type === 'change') {
      if (!authoredAdapter) continue;
      if (options.visibleThreadIds && !visible.has(thread.id)) continue;

      const resolvedGroupIds = resolvePendingChangeThreadGroupIds(
        { target: thread.target },
        commentsAttachment(ed, thread.id),
        authoredAdapter
      );
      for (const groupId of resolvedGroupIds) {
        let bucket = groupThreads.get(groupId);
        if (!bucket) {
          bucket = new Set<string>();
          groupThreads.set(groupId, bucket);
        }
        bucket.add(thread.id);
      }
      continue;
    }

    if (!visible.has(thread.id)) continue;
    const attachment = commentsAttachment(ed, thread.id);
    if (
      attachment?.type === 'range' &&
      attachment.status === 'attached' &&
      'range' in attachment
    ) {
      items.push({ id: thread.id, kind: 'comment', range: attachment.range });
    }
  }

  if (hasAuthored) {
    const groups = new Map<string, { group: AuthoredChange; range: Span }>();
    for (const change of authoredChanges(ed)) {
      const range = authoredRanges(ed, change.id)[0] ?? change.parts[0]?.base;
      if (!range) continue;
      const existing = groups.get(change.id);
      if (
        !existing ||
        compareSinglePoint(rangeStart(range), rangeStart(existing.range)) < 0
      ) {
        groups.set(change.id, { group: change, range });
      }
    }

    for (const { group, range } of groups.values()) {
      items.push({
        group,
        id: group.id,
        kind: 'suggestion',
        range,
        threadIds: [...(groupThreads.get(group.id) ?? [])],
      });
    }
  }

  const pendingRange = commentsPendingRange(ed);
  if (snapshot.pending && pendingRange) {
    items.push({
      id: FLOATING_DISCUSSION_PENDING_ID,
      kind: 'pending',
      pending: snapshot.pending,
      range: pendingRange,
    });
  }

  return items
    .map((item, index) => ({ index, item }))
    .sort(
      (a, b) =>
        compareSinglePoint(
          rangeStart(a.item.range),
          rangeStart(b.item.range)
        ) || a.index - b.index
    )
    .map(({ item }) => item);
}
