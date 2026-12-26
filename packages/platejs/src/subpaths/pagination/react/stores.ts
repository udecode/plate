import { createContext } from 'react';

import {
  normalizePageMargins,
  type PageColumns,
  type PageLayoutSnapshot,
  type PageMargins,
  type PageNumbering,
  type PagePlacedFootnote,
  type PageRect,
  type PageSettings,
  type PageStoryRoots,
} from '../../../pagination';
import {
  ALL_REF_WATCHERS,
  getHostLayoutStore,
  HOST_LAYOUT_STORES,
  notifyPrimaryEditableRefListeners,
  publishHostLayoutUpdate,
  type RefWatcher,
  registerPrimaryEditableRef,
} from './pagination-layout.internal';
import type {
  ComputedPaginationModel,
  InternalLayoutIntrospector,
} from './types';

export {
  ALL_REF_WATCHERS,
  getHostLayoutStore,
  HOST_LAYOUT_STORES,
  notifyPrimaryEditableRefListeners,
  type RefWatcher,
  registerPrimaryEditableRef,
};

const sameMargins = (
  a: PageMargins | undefined,
  b: PageMargins | undefined
): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const na = normalizePageMargins(a);
  const nb = normalizePageMargins(b);
  return (
    na.top === nb.top &&
    na.right === nb.right &&
    na.bottom === nb.bottom &&
    na.left === nb.left
  );
};

const sameStoryRoots = (
  a: PageStoryRoots | undefined,
  b: PageStoryRoots | undefined
): boolean =>
  a === b ||
  Boolean(
    a &&
    b &&
    a.default === b.default &&
    a.first === b.first &&
    a.even === b.even
  );

const sameColumns = (
  a: PageColumns | undefined,
  b: PageColumns | undefined
): boolean =>
  a === b ||
  Boolean(
    a &&
    b &&
    a.count === b.count &&
    a.fill === b.fill &&
    a.spacePx === b.spacePx &&
    a.separator === b.separator
  );

const sameNumbering = (
  a: PageNumbering | undefined,
  b: PageNumbering | undefined
): boolean =>
  a === b ||
  Boolean(
    a &&
    b &&
    a.position === b.position &&
    a.showOnFirstPage === b.showOnFirstPage &&
    a.startAt === b.startAt
  );

export function samePageSettings(
  l: PageSettings | null | undefined,
  r: PageSettings | null | undefined
): boolean {
  if (l === r) return true;
  if (
    !l ||
    !r ||
    l.preset !== r.preset ||
    l.orientation !== r.orientation ||
    l.differentFirstPage !== r.differentFirstPage ||
    l.differentOddEven !== r.differentOddEven ||
    l.headerMarginPx !== r.headerMarginPx ||
    l.footerMarginPx !== r.footerMarginPx ||
    !sameMargins(l.margins, r.margins) ||
    l.size?.widthPx !== r.size?.widthPx ||
    l.size?.heightPx !== r.size?.heightPx ||
    !sameColumns(l.columns, r.columns) ||
    !sameNumbering(l.pageNumbering, r.pageNumbering) ||
    !sameStoryRoots(l.headerRoots, r.headerRoots) ||
    !sameStoryRoots(l.footerRoots, r.footerRoots)
  ) {
    return false;
  }
  const ls = l.sections;
  const rs = r.sections;
  if ((ls?.length ?? 0) !== (rs?.length ?? 0)) return false;
  if (ls && rs && ls !== rs) {
    for (let i = 0; i < ls.length; i += 1) {
      const a = ls[i];
      const b = rs[i];
      if (
        a.afterBlockIndex !== b.afterBlockIndex ||
        a.breakType !== b.breakType ||
        a.preset !== b.preset ||
        a.orientation !== b.orientation ||
        a.differentFirstPage !== b.differentFirstPage ||
        a.headerMarginPx !== b.headerMarginPx ||
        a.footerMarginPx !== b.footerMarginPx ||
        a.linkHeaderToPrevious !== b.linkHeaderToPrevious ||
        a.linkFooterToPrevious !== b.linkFooterToPrevious ||
        !sameMargins(a.margins, b.margins) ||
        a.size?.widthPx !== b.size?.widthPx ||
        a.size?.heightPx !== b.size?.heightPx ||
        !sameColumns(a.columns, b.columns) ||
        !sameNumbering(a.pageNumbering, b.pageNumbering) ||
        !sameStoryRoots(a.headerRoots, b.headerRoots) ||
        !sameStoryRoots(a.footerRoots, b.footerRoots)
      ) {
        return false;
      }
    }
  }
  return true;
}

const sameRect = (a: PageRect | undefined, b: PageRect | undefined) =>
  a === b ||
  Boolean(
    a &&
    b &&
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.height === b.height
  );

const sameNotes = (
  a: readonly PagePlacedFootnote[] | undefined,
  b: readonly PagePlacedFootnote[] | undefined
) =>
  (a?.length ?? 0) === (b?.length ?? 0) &&
  (a === b ||
    !a ||
    a.every(
      (n, i) =>
        n.id === b?.[i]?.id &&
        n.originBlockKey === b?.[i]?.originBlockKey &&
        n.height === b?.[i]?.height
    ));

export function samePageLayoutSnapshot(
  l: PageLayoutSnapshot | null,
  r: PageLayoutSnapshot | null
): boolean {
  if (l === r) return true;
  if (
    !l ||
    !r ||
    l.pageCount !== r.pageCount ||
    l.pageGap !== r.pageGap ||
    l.settled !== r.settled ||
    l.converged !== r.converged ||
    l.iterations !== r.iterations ||
    l.pages.length !== r.pages.length ||
    !samePageSettings(l.settings, r.settings)
  ) {
    return false;
  }
  return l.pages.every((lp, i) => {
    const rp = r.pages[i];
    return (
      lp.index === rp.index &&
      lp.top === rp.top &&
      lp.width === rp.width &&
      lp.height === rp.height &&
      lp.sectionIndex === rp.sectionIndex &&
      lp.sectionPageIndex === rp.sectionPageIndex &&
      sameRect(lp.contentRect, rp.contentRect) &&
      sameRect(lp.bodyRect, rp.bodyRect) &&
      sameRect(lp.footnoteRect, rp.footnoteRect) &&
      sameNotes(lp.footnotes, rp.footnotes) &&
      (lp.columns?.length ?? 0) === (rp.columns?.length ?? 0) &&
      (lp.columns === rp.columns ||
        !lp.columns ||
        lp.columns.every((c, ci) => {
          const rc = rp.columns?.[ci];
          return (
            rc !== undefined &&
            c.bandIndex === rc.bandIndex &&
            c.columnIndex === rc.columnIndex &&
            sameRect(c.rect, rc.rect)
          );
        })) &&
      (lp.columnSeparators?.length ?? 0) ===
        (rp.columnSeparators?.length ?? 0) &&
      (lp.columnSeparators === rp.columnSeparators ||
        !lp.columnSeparators ||
        lp.columnSeparators.every((s, si) => {
          const rs = rp.columnSeparators?.[si];
          return (
            rs !== undefined &&
            s.x === rs.x &&
            s.top === rs.top &&
            s.height === rs.height
          );
        }))
    );
  });
}

export function sameLayoutIntrospector(
  l: InternalLayoutIntrospector | null,
  r: InternalLayoutIntrospector | null
): boolean {
  if (l === r) return true;
  if (
    !l ||
    !r ||
    l.pageCount !== r.pageCount ||
    l.converged !== r.converged ||
    l.iterations !== r.iterations ||
    l._keys.length !== r._keys.length ||
    l._placedInsertionPages.size !== r._placedInsertionPages.size ||
    l._markersByPageAndKind.size !== r._markersByPageAndKind.size
  ) {
    return false;
  }
  for (let p = 0; p < l.pageCount; p += 1) {
    if (l.getDisplayPageNumber(p) !== r.getDisplayPageNumber(p)) return false;
    const lp = l._pages[p];
    const rp = r._pages[p];
    if (
      (lp?.sectionIndex ?? 0) !== (rp?.sectionIndex ?? 0) ||
      (lp?.sectionPageIndex ?? p) !== (rp?.sectionPageIndex ?? p)
    ) {
      return false;
    }
  }
  for (let i = 0; i < l._keys.length; i += 1) {
    if (
      l._keys[i] !== r._keys[i] ||
      l._blockPages[i] !== r._blockPages[i] ||
      l._blockEndPages[i] !== r._blockEndPages[i]
    ) {
      return false;
    }
  }
  for (const [k, pageIdx] of l._placedInsertionPages) {
    if (r._placedInsertionPages.get(k) !== pageIdx) return false;
  }
  for (const [k, list] of l._markersByPageAndKind) {
    const other = r._markersByPageAndKind.get(k);
    if (
      !other ||
      other.length !== list.length ||
      list.some((v, i) => v !== other[i])
    ) {
      return false;
    }
  }
  return true;
}

export const getHostLayoutSnapshot = (
  host: HTMLElement
): PageLayoutSnapshot | null =>
  (HOST_LAYOUT_STORES.get(host)?.snapshot as PageLayoutSnapshot | null) ?? null;

export function publishHostLayoutState(
  host: HTMLElement,
  nextSnapshot: PageLayoutSnapshot | null,
  nextIntrospector: InternalLayoutIntrospector | null
): void {
  const store = getHostLayoutStore(host);
  publishHostLayoutUpdate(
    host,
    nextSnapshot,
    nextIntrospector,
    !samePageLayoutSnapshot(
      (store.snapshot as PageLayoutSnapshot | null) ?? null,
      nextSnapshot
    ),
    !sameLayoutIntrospector(
      (store.introspector as InternalLayoutIntrospector | null) ?? null,
      nextIntrospector
    )
  );
}

export const PaginationContext = createContext<ComputedPaginationModel | null>(
  null
);
export const PaginationContentNestingContext = createContext(false);
