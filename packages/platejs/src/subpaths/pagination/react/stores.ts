import { createContext } from 'react';

import {
  normalizePageMargins,
  type PageLayoutSnapshot,
  type PageMargins,
  type PagePlacedFootnote,
  type PageRect,
  type PageSettings,
} from '../../../pagination';
import {
  ALL_REF_WATCHERS,
  getHostLayoutStore,
  HOST_LAYOUT_STORES,
  notifyPrimaryEditableRefListeners,
  publishHostLayoutUpdate,
  type RefWatcher,
  registerPrimaryEditableRef,
  samePaginationBlockLocation,
} from '../../../react/pagination-layout.internal';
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
    !sameMargins(l.margins, r.margins) ||
    l.size?.widthPx !== r.size?.widthPx ||
    l.size?.heightPx !== r.size?.heightPx ||
    l.columns?.count !== r.columns?.count ||
    l.columns?.fill !== r.columns?.fill ||
    l.columns?.spacePx !== r.columns?.spacePx ||
    l.columns?.separator !== r.columns?.separator ||
    l.pageNumbering?.position !== r.pageNumbering?.position ||
    l.pageNumbering?.showOnFirstPage !== r.pageNumbering?.showOnFirstPage ||
    l.pageNumbering?.startAt !== r.pageNumbering?.startAt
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
        !sameMargins(a.margins, b.margins) ||
        a.size?.widthPx !== b.size?.widthPx ||
        a.size?.heightPx !== b.size?.heightPx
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
      sameNotes(lp.footnotes, rp.footnotes)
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
    l._blockToPage.size !== r._blockToPage.size ||
    l._markersByPageAndKind.size !== r._markersByPageAndKind.size
  ) {
    return false;
  }
  for (const [k, loc] of l._blockToPage) {
    if (!samePaginationBlockLocation(loc, r._blockToPage.get(k))) return false;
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
