import type {
  PageInsertionBudget,
  PageLayoutPage,
  PagePlacedFootnote,
  PageRect,
} from '../../../pagination';
import type { FlowBlockFootnote } from './types';

export type NormalizedFootnoteBudget = Readonly<{
  footnoteGapPx: number;
  footnoteSeparatorHeightPx: number;
  maxFootnoteRatio: number;
  minBodyHeightPx: number;
}>;

const DEFAULT_FOOTNOTE_BUDGET: NormalizedFootnoteBudget = Object.freeze({
  footnoteGapPx: 4,
  footnoteSeparatorHeightPx: 12,
  maxFootnoteRatio: 0.65,
  minBodyHeightPx: 72,
});

export function normalizeFootnoteBudget(
  budget?: PageInsertionBudget
): NormalizedFootnoteBudget {
  if (!budget) return DEFAULT_FOOTNOTE_BUDGET;
  const raw = budget as Readonly<{
    footnoteGapPx?: number;
    footnoteSeparatorHeightPx?: number;
    maxFootnoteRatio?: number;
    minBodyHeightPx?: number;
  }>;
  const clamp = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : fallback;
  return Object.freeze({
    footnoteGapPx: clamp(
      raw.footnoteGapPx,
      DEFAULT_FOOTNOTE_BUDGET.footnoteGapPx,
      0,
      200
    ),
    footnoteSeparatorHeightPx: clamp(
      raw.footnoteSeparatorHeightPx,
      DEFAULT_FOOTNOTE_BUDGET.footnoteSeparatorHeightPx,
      0,
      200
    ),
    maxFootnoteRatio: clamp(
      raw.maxFootnoteRatio,
      DEFAULT_FOOTNOTE_BUDGET.maxFootnoteRatio,
      0.1,
      0.95
    ),
    minBodyHeightPx: clamp(
      raw.minBodyHeightPx,
      DEFAULT_FOOTNOTE_BUDGET.minBodyHeightPx,
      16,
      1000
    ),
  });
}

export type MutablePageInsertions = {
  footnoteHeight: number;
  footnotes: PagePlacedFootnote[];
  pageHasBody: boolean;
};

export type PendingFootnoteDeferral = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

export function createEmptyPageInsertions(): MutablePageInsertions {
  return {
    footnoteHeight: 0,
    footnotes: [],
    pageHasBody: false,
  };
}

export function remainingFootnoteBudget(
  page: PageLayoutPage,
  ins: MutablePageInsertions,
  budget: NormalizedFootnoteBudget
): number {
  const contentHeight = page.contentRect.height;
  const minBody = Math.min(
    budget.minBodyHeightPx,
    Math.max(1, Math.floor(contentHeight * 0.25))
  );
  const maxFn = Math.min(
    Math.floor(contentHeight * budget.maxFootnoteRatio),
    Math.max(0, contentHeight - minBody)
  );
  return Math.max(0, maxFn - ins.footnoteHeight);
}

export function incrementalFootnoteCost(
  existingCount: number,
  addedHeights: readonly number[],
  budget: NormalizedFootnoteBudget
): number {
  let cost = 0;
  let count = existingCount;
  for (const rawHeight of addedHeights) {
    const h = Math.max(0, rawHeight ?? 0);
    cost +=
      count === 0
        ? budget.footnoteSeparatorHeightPx + h
        : budget.footnoteGapPx + h;
    count += 1;
  }
  return cost;
}

export function addPlacedFootnote(
  ins: MutablePageInsertions,
  placed: PagePlacedFootnote,
  budget: NormalizedFootnoteBudget
): void {
  const cost =
    ins.footnotes.length === 0
      ? budget.footnoteSeparatorHeightPx + placed.height
      : budget.footnoteGapPx + placed.height;
  ins.footnotes.push(placed);
  ins.footnoteHeight += cost;
}

export function expandTransitiveFootnotes(
  directFootnotes: readonly FlowBlockFootnote[] | undefined,
  definitionCitations: ReadonlyMap<string, readonly FlowBlockFootnote[]>,
  alreadyReserved: ReadonlySet<string>,
  originBlockKey: string
): Array<Readonly<{ fn: FlowBlockFootnote; originBlockKey: string }>> {
  if (!directFootnotes || directFootnotes.length === 0) return [];
  const result: Array<
    Readonly<{ fn: FlowBlockFootnote; originBlockKey: string }>
  > = [];
  const seen = new Set<string>(alreadyReserved);
  const queue: FlowBlockFootnote[] = [];

  for (const fn of directFootnotes) {
    if (!fn || seen.has(fn.id)) continue;
    seen.add(fn.id);
    result.push({ fn, originBlockKey });
    queue.push(fn);
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    const nested = definitionCitations.get(current.id);
    if (!nested) continue;
    for (const child of nested) {
      if (!child || seen.has(child.id) || child.id === originBlockKey) continue;
      seen.add(child.id);
      result.push({ fn: child, originBlockKey });
      queue.push(child);
    }
  }
  return result;
}

export function finalizePageInsertions(
  page: PageLayoutPage,
  ins: MutablePageInsertions
): PageLayoutPage {
  if (ins.footnotes.length === 0) return page;
  const contentTop = page.contentRect.top;
  const contentHeight = page.contentRect.height;
  const contentBottom = contentTop + contentHeight;
  const clampedFootnoteHeight = Math.min(contentHeight, ins.footnoteHeight);
  const footnoteTop = Math.max(
    contentTop,
    contentBottom - clampedFootnoteHeight
  );
  const bodyRect: PageRect = Object.freeze({
    height: Math.max(0, footnoteTop - contentTop),
    left: page.contentRect.left,
    top: contentTop,
    width: page.contentRect.width,
  });
  const footnoteRect: PageRect = Object.freeze({
    height: clampedFootnoteHeight,
    left: page.contentRect.left,
    top: footnoteTop,
    width: page.contentRect.width,
  });
  return Object.freeze({
    ...page,
    bodyRect,
    footnoteRect,
    footnotes: Object.freeze(ins.footnotes.slice()),
  });
}

export function measureFootnoteDefinitionHeights(
  editable: HTMLElement,
  footnoteDefinitionKeys: ReadonlySet<string> | undefined,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  zoom: number,
  defHeights: Map<string, number>
): void {
  if (!footnoteDefinitionKeys || footnoteDefinitionKeys.size === 0) return;
  const hadMeasuring = editable.hasAttribute(
    'data-editor-pagination-measuring'
  );
  let toggledMeasuring = false;
  try {
    for (const defKey of footnoteDefinitionKeys) {
      const defEl = blockByKey.get(defKey);
      if (!defEl) continue;
      if (
        !hadMeasuring &&
        !toggledMeasuring &&
        defEl.getAttribute('data-editor-page-placed-insertion') === 'true'
      ) {
        editable.setAttribute('data-editor-pagination-measuring', 'true');
        toggledMeasuring = true;
      }
      const h = defEl.getBoundingClientRect().height / zoom;
      if (h > 0) {
        defHeights.set(defKey, h);
      }
    }
  } finally {
    if (toggledMeasuring) {
      editable.removeAttribute('data-editor-pagination-measuring');
    }
  }
}

export function syncPlacedInsertionAttrs(
  hidePlacedInsertions: boolean,
  blockByKey: ReadonlyMap<string, HTMLElement>,
  placedInsertions: ReadonlyMap<string, number> | undefined
): void {
  for (const [elKey, el] of blockByKey) {
    const shouldHide =
      hidePlacedInsertions && Boolean(placedInsertions?.has(elKey));
    if (shouldHide) {
      if (el.getAttribute('data-editor-page-placed-insertion') !== 'true') {
        el.setAttribute('data-editor-page-placed-insertion', 'true');
      }
    } else if (el.hasAttribute('data-editor-page-placed-insertion')) {
      el.removeAttribute('data-editor-page-placed-insertion');
    }
  }
}
