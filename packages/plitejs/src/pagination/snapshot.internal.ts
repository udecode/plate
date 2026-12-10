import type {
  PageLayoutColumn,
  PageLayoutColumnSeparator,
  PageLayoutPage,
  PageLayoutSnapshot,
  PagePlacedFootnote,
  PageRect,
  PageSettings,
} from './index';
import { buildUniformPages } from './page-transitions.internal';
import {
  DEFAULT_PAGE_GAP,
  resolvePageMetrics,
  samePageSettings,
} from './settings.internal';

const cloneFrozenSettings = (settings: PageSettings): PageSettings =>
  Object.freeze({
    ...(settings.columns !== undefined
      ? { columns: Object.freeze({ ...settings.columns }) }
      : {}),
    ...(settings.differentFirstPage !== undefined
      ? { differentFirstPage: settings.differentFirstPage }
      : {}),
    ...(settings.differentOddEven !== undefined
      ? { differentOddEven: settings.differentOddEven }
      : {}),
    ...(settings.footerRoots !== undefined
      ? { footerRoots: Object.freeze({ ...settings.footerRoots }) }
      : {}),
    ...(settings.headerRoots !== undefined
      ? { headerRoots: Object.freeze({ ...settings.headerRoots }) }
      : {}),
    margins:
      typeof settings.margins === 'number'
        ? settings.margins
        : Object.freeze({ ...settings.margins }),
    ...(settings.orientation !== undefined
      ? { orientation: settings.orientation }
      : {}),
    ...(settings.pageNumbering !== undefined
      ? { pageNumbering: Object.freeze({ ...settings.pageNumbering }) }
      : {}),
    preset: settings.preset,
    ...(settings.sections !== undefined && settings.sections.length > 0
      ? {
          sections: Object.freeze(
            settings.sections.map((section) =>
              Object.freeze({
                ...section,
                ...(section.columns !== undefined
                  ? { columns: Object.freeze({ ...section.columns }) }
                  : {}),
                ...(section.footerRoots !== undefined
                  ? { footerRoots: Object.freeze({ ...section.footerRoots }) }
                  : {}),
                ...(section.headerRoots !== undefined
                  ? { headerRoots: Object.freeze({ ...section.headerRoots }) }
                  : {}),
                ...(section.margins !== undefined &&
                typeof section.margins !== 'number'
                  ? { margins: Object.freeze({ ...section.margins }) }
                  : {}),
                ...(section.pageNumbering !== undefined
                  ? {
                      pageNumbering: Object.freeze({
                        ...section.pageNumbering,
                      }),
                    }
                  : {}),
                ...(section.size !== undefined
                  ? { size: Object.freeze({ ...section.size }) }
                  : {}),
              })
            )
          ),
        }
      : {}),
    ...(settings.size !== undefined
      ? { size: Object.freeze({ ...settings.size }) }
      : {}),
  });

export const buildPageLayoutSnapshot = (
  pageCount: number,
  settings: PageSettings,
  pageGap = DEFAULT_PAGE_GAP,
  explicitPages?: readonly PageLayoutPage[],
  settled = true,
  convergence?: Readonly<{ converged?: boolean; iterations?: number }>
): PageLayoutSnapshot => {
  const safeGap =
    Number.isFinite(pageGap) && pageGap >= 0 ? pageGap : DEFAULT_PAGE_GAP;
  const frozenSettings = cloneFrozenSettings(settings);
  const pages =
    explicitPages && explicitPages.length > 0
      ? Object.freeze(explicitPages.slice())
      : Object.freeze(
          buildUniformPages(
            Math.max(1, pageCount),
            resolvePageMetrics(frozenSettings, safeGap)
          )
        );

  return Object.freeze({
    converged: convergence?.converged ?? true,
    iterations: convergence?.iterations ?? 1,
    pageCount: pages.length,
    pageGap: safeGap,
    pages,
    settled,
    settings: frozenSettings,
  });
};

const samePageLayoutColumns = (
  left: readonly PageLayoutColumn[] | undefined,
  right: readonly PageLayoutColumn[] | undefined
): boolean => {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;

  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;

  for (let i = 0; i < lLen; i += 1) {
    const lc = left?.[i];
    const rc = right?.[i];

    if (
      !lc ||
      !rc ||
      lc.bandIndex !== rc.bandIndex ||
      lc.columnIndex !== rc.columnIndex ||
      lc.rect.top !== rc.rect.top ||
      lc.rect.left !== rc.rect.left ||
      lc.rect.width !== rc.rect.width ||
      lc.rect.height !== rc.rect.height
    ) {
      return false;
    }
  }

  return true;
};

const samePageLayoutSeparators = (
  left: readonly PageLayoutColumnSeparator[] | undefined,
  right: readonly PageLayoutColumnSeparator[] | undefined
): boolean => {
  const lLen = left?.length ?? 0;
  const rLen = right?.length ?? 0;

  if (lLen !== rLen) return false;
  if (lLen === 0 || left === right) return true;

  for (let i = 0; i < lLen; i += 1) {
    const ls = left?.[i];
    const rs = right?.[i];

    if (
      !ls ||
      !rs ||
      ls.bandIndex !== rs.bandIndex ||
      ls.x !== rs.x ||
      ls.top !== rs.top ||
      ls.height !== rs.height
    ) {
      return false;
    }
  }

  return true;
};

const sameOptionalRect = (
  left: PageRect | undefined,
  right: PageRect | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.top === right.top &&
    left.left === right.left &&
    left.width === right.width &&
    left.height === right.height
  );
};

const samePlacedFootnotes = (
  left: readonly PagePlacedFootnote[] | undefined,
  right: readonly PagePlacedFootnote[] | undefined
): boolean => {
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
};

export const samePageLayoutSnapshot = (
  left: PageLayoutSnapshot | null,
  right: PageLayoutSnapshot | null,
  options?: Readonly<{ ignoreConvergenceMeta?: boolean }>
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left.pageGap !== right.pageGap ||
    left.settled !== right.settled ||
    (!options?.ignoreConvergenceMeta &&
      (left.converged !== right.converged ||
        left.iterations !== right.iterations)) ||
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
      !samePlacedFootnotes(lp.footnotes, rp.footnotes) ||
      !samePageLayoutColumns(lp.columns, rp.columns) ||
      !samePageLayoutSeparators(lp.columnSeparators, rp.columnSeparators)
    ) {
      return false;
    }
  }

  return true;
};
