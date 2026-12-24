import {
  type Editor,
  type Range,
  rangeStart as plateRangeStart,
  resolveDOMNode,
} from 'platejs';
import {
  type AuthoredChangeGroup,
  type AuthoredViewBlock,
  type AuthoredViewBlockTarget,
  authoredChanges,
  authoredGroupOf,
  authoredOutcome,
  type AuthoredPlugin,
  authoredView as readAuthoredView,
  authoredViewBlocks,
} from 'platejs/authored';
import {
  type BaseCommentsPlugin,
  commentsAttachment,
  commentsGetSnapshot,
  commentsGetThreads,
  commentsPendingRange,
  type PendingComment,
} from 'platejs/comments';
import {
  measureRangeAnchors,
  projectViewportRectToContainer,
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

export type FloatingDiscussionPluginRef = typeof BaseCommentsPlugin;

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
  | Readonly<{ id: string; kind: 'comment'; range: Range }>
  | Readonly<{
      group: AuthoredChangeGroup;
      id: string;
      kind: 'suggestion';
      range: Range;
      threadIds: readonly string[];
    }>
  | Readonly<{
      id: typeof FLOATING_DISCUSSION_PENDING_ID;
      kind: 'pending';
      pending: PendingComment;
      range: Range;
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
  const tops = sorted.map((card) => Math.max(minTop, card.anchorTop));
  const activeIdx = sorted.findIndex((card) => card.isActive);

  if (activeIdx !== -1) {
    for (let i = activeIdx - 1; i >= 0; i -= 1) {
      const nextTop = tops[i + 1];
      const maxTop = nextTop - sorted[i].cardHeight - gapPx;
      tops[i] = Math.min(tops[i], maxTop);
    }
    for (let i = activeIdx + 1; i < sorted.length; i += 1) {
      const prevBottom = tops[i - 1] + sorted[i - 1].cardHeight + gapPx;
      tops[i] = Math.max(tops[i], prevBottom);
    }
  } else {
    for (let i = 1; i < sorted.length; i += 1) {
      const prevBottom = tops[i - 1] + sorted[i - 1].cardHeight + gapPx;
      tops[i] = Math.max(tops[i], prevBottom);
    }
  }

  const clampTop = options?.clampTop ?? true;

  if (clampTop && tops.length > 0 && tops[0] < minTop) {
    tops[0] = minTop;
    for (let i = 1; i < sorted.length; i += 1) {
      const prevBottom = tops[i - 1] + sorted[i - 1].cardHeight + gapPx;
      tops[i] = Math.max(tops[i], prevBottom);
    }
  }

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
      resolveDOMRange: (range: Range) => globalThis.Range | null;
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

  const targets = new Map<string, RangeAnchorTarget>();
  for (const item of items) {
    targets.set(item.id, { kind: 'range', range: item.range });
  }

  const measured = measureRangeAnchors(editor, targets, {
    container,
    editable,
  });

  const hasAuthored = Boolean(
    options?.authoredPlugin && editor.plugin(options.authoredPlugin).installed
  );
  const authoredView = hasAuthored ? readAuthoredView(editor) : null;
  const inPreview =
    authoredView !== null &&
    authoredView !== undefined &&
    'preview' in authoredView &&
    authoredView.preview !== undefined;

  const previewRangeTargets = new Map<string, RangeAnchorTarget>();
  const fallbackBlockKeys = new Map<string, ReturnType<Editor['key']>>();

  for (const item of items) {
    const top = anchorTopFromRangeGeometry(
      measured.get(item.id),
      originTop,
      zoom,
      anchorOffset,
      Boolean(frame)
    );
    if (top !== null) {
      tops.set(item.id, top);
      continue;
    }

    if (hasAuthored) {
      const viewBlocks = authoredViewBlocks(
        editor,
        item.kind === 'suggestion'
          ? { groupId: item.id }
          : { range: item.range }
      );
      if (viewBlocks.length > 0) {
        const previewRange = viewBlocks.find((b) => b.ranges.length > 0)
          ?.ranges[0];
        if (previewRange) {
          previewRangeTargets.set(item.id, {
            kind: 'range',
            range: previewRange,
          });
        }
        fallbackBlockKeys.set(item.id, viewBlocks[0].key);
        continue;
      }
      if (inPreview) continue;
    }

    const start = plateRangeStart(item.range);
    if (start.root === editor.state.root) {
      const key = editor.key([start.path[0]]);
      if (key) fallbackBlockKeys.set(item.id, key);
    }
  }

  if (previewRangeTargets.size > 0) {
    const previewMeasured = measureRangeAnchors(editor, previewRangeTargets, {
      container,
      editable,
    });
    for (const [id, geometry] of previewMeasured) {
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
    }
  }

  for (const [id, key] of fallbackBlockKeys) {
    if (!key) continue;
    const node = resolveDOMNode(editor, key);
    if (!node) continue;
    const rawRect = node.getBoundingClientRect();
    if (!isPaintedRect(rawRect)) continue;
    const projected = frame
      ? projectViewportRectToContainer(
          {
            bottom: rawRect.bottom,
            height: rawRect.height,
            left: rawRect.left,
            right: rawRect.right,
            top: rawRect.top,
            width: rawRect.width,
            x: rawRect.left,
            y: rawRect.top,
          },
          frame
        )
      : null;
    const top = projected
      ? Math.max(projected.top - anchorOffset, 0)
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
  return `[data-editor-authored-change][data-editor-authored-groups~="${escaped}"]{--suggestion-bg:var(--suggestion-hover)!important;--suggestion-fg:var(--suggestion-active)!important}`;
}

export type FloatingDiscussionCommentsApi = Readonly<{
  attachment: (id: string) =>
    | Readonly<{ range: Range; status: 'attached'; type: 'range' }>
    | Readonly<{
        activeChangeId?: string | null;
        groupId?: string | null;
        locations?: ReadonlyArray<Readonly<{ changeId: string; range: Range }>>;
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
  pendingRange: () => Range | null;
}>;

export type FloatingDiscussionAuthoredRead = Readonly<{
  changes: (options: Readonly<{ cursor?: string; limit: number }>) => Readonly<{
    cursor?: string | null;
    items: ReadonlyArray<Readonly<{ id: string; ranges: readonly Range[] }>>;
  }>;
  groupOf: (changeId: string) => AuthoredChangeGroup | null | undefined;
  outcome?: (id: string, incarnation?: string) => string | null | undefined;
  viewBlocks?: (
    target: AuthoredViewBlockTarget
  ) => readonly AuthoredViewBlock[];
}>;

export type FloatingDiscussionEditorLike = Readonly<{
  plugin: {
    (
      plugin: typeof BaseCommentsPlugin
    ): Readonly<{ api: FloatingDiscussionCommentsApi; installed: boolean }>;
    (
      plugin: typeof AuthoredPlugin
    ): Readonly<{ installed: boolean; read: FloatingDiscussionAuthoredRead }>;
  };
}>;

export type ReadFloatingDiscussionItemsOptions = Readonly<{
  authoredPlugin?: typeof AuthoredPlugin;
  commentsPlugin: typeof BaseCommentsPlugin;
  includeSuggestions?: boolean;
  visibleThreadIds?: readonly string[];
}>;

const compareSinglePoint = (a: Range['anchor'], b: Range['anchor']): number => {
  const rootA = a.root ?? '';
  const rootB = b.root ?? '';
  if (rootA !== rootB) return rootA < rootB ? -1 : 1;
  const len = Math.min(a.path.length, b.path.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a.path[i] - b.path[i];
    if (diff !== 0) return diff;
  }
  if (a.path.length !== b.path.length) {
    return a.path.length - b.path.length;
  }
  return a.offset - b.offset;
};

const rangeStart = (range: Range): Range['anchor'] =>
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
  const commentsPortal = editor.plugin(options.commentsPlugin);
  if (!commentsPortal.installed) return [];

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
    editor.plugin(options.authoredPlugin).installed
  );
  const authoredAdapter = hasAuthored
    ? {
        groupOf: (changeId: string) => authoredGroupOf(ed, changeId),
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
    const groups = new Map<
      string,
      { group: AuthoredChangeGroup; range: Range }
    >();
    const seenCursors = new Set<string>();
    for (let cursor: string | undefined; ;) {
      const { cursor: nextCursor, items: pageItems } = authoredChanges(ed, {
        cursor,
        limit: 200,
      });
      for (const change of pageItems) {
        const group = authoredGroupOf(ed, change.id);
        const range =
          change.ranges[0] ??
          (group
            ? authoredViewBlocks(ed, { groupId: group.id }).find(
                (block) => block.ranges.length > 0
              )?.ranges[0]
            : undefined);
        if (!group || !range) continue;
        // A group's card anchors at its earliest change, whatever order the
        // changes are listed in.
        const existing = groups.get(group.id);
        if (
          !existing ||
          compareSinglePoint(rangeStart(range), rangeStart(existing.range)) < 0
        ) {
          groups.set(group.id, { group, range });
        }
      }
      if (!nextCursor || seenCursors.has(nextCursor)) break;
      seenCursors.add(nextCursor);
      cursor = nextCursor;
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
