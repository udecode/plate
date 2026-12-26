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
  RowBreakStore,
} from './types';

export {
  ALL_REF_WATCHERS,
  getHostLayoutStore,
  HOST_LAYOUT_STORES,
  notifyPrimaryEditableRefListeners,
  type RefWatcher,
  registerPrimaryEditableRef,
};

function samePageMargins(
  a: PageMargins | undefined,
  b: PageMargins | undefined
): boolean {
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
}

export function samePageSettings(
  left: PageSettings | null | undefined,
  right: PageSettings | null | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.preset !== right.preset ||
    left.orientation !== right.orientation ||
    left.differentFirstPage !== right.differentFirstPage ||
    left.differentOddEven !== right.differentOddEven ||
    !samePageMargins(left.margins, right.margins) ||
    left.size?.widthPx !== right.size?.widthPx ||
    left.size?.heightPx !== right.size?.heightPx ||
    left.columns?.count !== right.columns?.count ||
    left.columns?.fill !== right.columns?.fill ||
    left.columns?.spacePx !== right.columns?.spacePx ||
    left.columns?.separator !== right.columns?.separator ||
    left.pageNumbering?.position !== right.pageNumbering?.position ||
    left.pageNumbering?.showOnFirstPage !==
      right.pageNumbering?.showOnFirstPage ||
    left.pageNumbering?.startAt !== right.pageNumbering?.startAt
  ) {
    return false;
  }
  const lSec = left.sections;
  const rSec = right.sections;
  const lLen = lSec?.length ?? 0;
  const rLen = rSec?.length ?? 0;
  if (lLen !== rLen) return false;
  if (lSec && rSec && lSec !== rSec) {
    for (let i = 0; i < lLen; i += 1) {
      const ls = lSec[i];
      const rs = rSec[i];
      if (
        ls.afterBlockIndex !== rs.afterBlockIndex ||
        ls.breakType !== rs.breakType ||
        ls.preset !== rs.preset ||
        ls.orientation !== rs.orientation ||
        !samePageMargins(ls.margins, rs.margins) ||
        ls.size?.widthPx !== rs.size?.widthPx ||
        ls.size?.heightPx !== rs.size?.heightPx
      ) {
        return false;
      }
    }
  }
  return true;
}

function sameOptionalRect(
  left: PageRect | undefined,
  right: PageRect | undefined
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.top === right.top &&
    left.left === right.left &&
    left.width === right.width &&
    left.height === right.height
  );
}

function samePlacedFootnotes(
  left: readonly PagePlacedFootnote[] | undefined,
  right: readonly PagePlacedFootnote[] | undefined
): boolean {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;
  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;
  for (let i = 0; i < lLen; i += 1) {
    const lf = left?.[i];
    const rf = right?.[i];
    if (
      !lf ||
      !rf ||
      lf.id !== rf.id ||
      lf.originBlockKey !== rf.originBlockKey ||
      lf.height !== rf.height
    ) {
      return false;
    }
  }
  return true;
}

export function samePageLayoutSnapshot(
  left: PageLayoutSnapshot | null,
  right: PageLayoutSnapshot | null
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left.pageGap !== right.pageGap ||
    left.settled !== right.settled ||
    left.converged !== right.converged ||
    left.iterations !== right.iterations ||
    left.pages.length !== right.pages.length ||
    !samePageSettings(left.settings, right.settings)
  ) {
    return false;
  }
  for (let i = 0; i < left.pages.length; i += 1) {
    const lp = left.pages[i];
    const rp = right.pages[i];
    if (
      lp.index !== rp.index ||
      lp.top !== rp.top ||
      lp.width !== rp.width ||
      lp.height !== rp.height ||
      lp.sectionIndex !== rp.sectionIndex ||
      lp.sectionPageIndex !== rp.sectionPageIndex ||
      lp.contentRect.top !== rp.contentRect.top ||
      lp.contentRect.left !== rp.contentRect.left ||
      lp.contentRect.width !== rp.contentRect.width ||
      lp.contentRect.height !== rp.contentRect.height ||
      !sameOptionalRect(lp.bodyRect, rp.bodyRect) ||
      !sameOptionalRect(lp.footnoteRect, rp.footnoteRect) ||
      !samePlacedFootnotes(lp.footnotes, rp.footnotes)
    ) {
      return false;
    }
  }
  return true;
}

export function sameLayoutIntrospector(
  left: InternalLayoutIntrospector | null,
  right: InternalLayoutIntrospector | null
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left.converged !== right.converged ||
    left.iterations !== right.iterations ||
    left._blockToPage.size !== right._blockToPage.size ||
    left._markersByPageAndKind.size !== right._markersByPageAndKind.size
  ) {
    return false;
  }
  for (const [key, loc] of left._blockToPage) {
    if (!samePaginationBlockLocation(loc, right._blockToPage.get(key))) {
      return false;
    }
  }
  for (const [key, list] of left._markersByPageAndKind) {
    const other = right._markersByPageAndKind.get(key);
    if (!other || other.length !== list.length) return false;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] !== other[i]) return false;
    }
  }
  return true;
}

export function getHostLayoutSnapshot(
  host: HTMLElement
): PageLayoutSnapshot | null {
  return (
    (HOST_LAYOUT_STORES.get(host)?.snapshot as PageLayoutSnapshot | null) ??
    null
  );
}

export function publishHostLayoutState(
  host: HTMLElement,
  nextSnapshot: PageLayoutSnapshot | null,
  nextIntrospector: InternalLayoutIntrospector | null
): void {
  const store = getHostLayoutStore(host);
  const prevSnapshot = (store.snapshot as PageLayoutSnapshot | null) ?? null;
  const prevIntrospector =
    (store.introspector as InternalLayoutIntrospector | null) ?? null;

  const snapshotChanged = !samePageLayoutSnapshot(prevSnapshot, nextSnapshot);
  const introspectorChanged = !sameLayoutIntrospector(
    prevIntrospector,
    nextIntrospector
  );

  publishHostLayoutUpdate(
    host,
    nextSnapshot,
    nextIntrospector,
    snapshotChanged,
    introspectorChanged
  );
}

export function createRowBreakStore(): RowBreakStore {
  const values = new Map<string, number>();
  const listenersByKey = new Map<string, Set<() => void>>();
  const keySubscribedListeners = new Set<(key: string) => void>();

  const notify = (key: string) => {
    listenersByKey.get(key)?.forEach((listener) => listener());
  };

  return {
    clearAll: () => {
      if (values.size === 0) return false;
      const prevKeys = Array.from(values.keys());
      values.clear();
      prevKeys.forEach(notify);
      return true;
    },
    get: (key) => values.get(key) ?? 0,
    hasSubscribers: (key) => (listenersByKey.get(key)?.size ?? 0) > 0,
    onKeySubscribed: (listener) => {
      keySubscribedListeners.add(listener);
      return () => {
        keySubscribedListeners.delete(listener);
      };
    },
    setAll: (next) => {
      const changed = new Set<string>();
      for (const [key, prevVal] of values) {
        const nextVal = next.get(key) ?? 0;
        if (Math.abs(prevVal - nextVal) > 0.5) changed.add(key);
      }
      for (const [key, nextVal] of next) {
        const prevVal = values.get(key) ?? 0;
        if (Math.abs(prevVal - nextVal) > 0.5) changed.add(key);
      }
      if (changed.size === 0) return false;
      values.clear();
      for (const [key, val] of next) {
        if (val > 0.5) values.set(key, val);
      }
      changed.forEach(notify);
      return true;
    },
    subscribe: (key, listener) => {
      let set = listenersByKey.get(key);
      const isFirst = !set || set.size === 0;
      if (!set) {
        set = new Set();
        listenersByKey.set(key, set);
      }
      set.add(listener);
      if (isFirst) {
        keySubscribedListeners.forEach((cb) => cb(key));
      }
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) listenersByKey.delete(key);
      };
    },
  };
}

export const PaginationContext = createContext<ComputedPaginationModel | null>(
  null
);

export const PaginationContentNestingContext = createContext(false);
