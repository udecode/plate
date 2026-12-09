import {
  computeFlowPageBreaks,
  hasFlowBlockExtensions,
  isFlowPageSliceResult,
} from './flow-insertions.internal';
import type {
  ConvergePageLayoutOptions,
  ConvergePageLayoutOutput,
  LayoutIntrospector,
  PageBlockLocation,
  PageFlowBlock,
  PageFlowMarker,
  PageLayoutPage,
  PageLayoutSnapshot,
  PageLineBreak,
  PageRunningMarkerPolicy,
  PageSettings,
} from './index';
import {
  buildPageLayoutSnapshot,
  computePageBreaks,
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  resolvePageMetrics,
  samePageLayoutSnapshot,
} from './page-slicer.internal';

/** Hard upper bound on fixed-point layout introspection iterations (Typst parity). */
export const MAX_LAYOUT_INTROSPECTION_ITERS = 5;

export type LayoutIntrospectorInput = Readonly<{
  blockEndPages?: readonly number[];
  blockPages: readonly number[];
  blockTops?: readonly number[];
  converged: boolean;
  heights?: readonly number[];
  iterations: number;
  keys: readonly string[];
  markersByKey?: ReadonlyMap<string, readonly PageFlowMarker[]>;
  pages: readonly PageLayoutPage[];
  placedInsertionPages?: ReadonlyMap<string, number>;
  previousLocations?: ReadonlyMap<string, PageBlockLocation>;
  settings: PageSettings;
}>;

export type InternalLayoutIntrospector = LayoutIntrospector &
  Readonly<{
    _locations: ReadonlyMap<string, PageBlockLocation>;
    _runningFirst: ReadonlyArray<ReadonlyMap<string, string>>;
    _runningLast: ReadonlyArray<ReadonlyMap<string, string>>;
  }>;

/**
 * Compute the 1-based logical display page number for `pageIndex`, honoring
 * per-section and document `pageNumbering.startAt` independently of whether
 * first-page footer chrome is hidden (`showOnFirstPage: false`).
 */
const computeDisplayPageNumbers = (
  pages: readonly PageLayoutPage[],
  settings: PageSettings
): readonly number[] => {
  const result = new Array<number>(pages.length);
  const { sections } = settings;
  const docStartAt = settings.pageNumbering?.startAt ?? 1;
  let runningNum = docStartAt;

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    const section = sections?.[page.sectionIndex];

    if (
      page.sectionPageIndex === 0 &&
      section?.pageNumbering?.startAt !== undefined
    ) {
      runningNum = section.pageNumbering.startAt;
    } else if (i > 0) {
      runningNum += 1;
    }

    result[i] = runningNum;
  }

  return result;
};

const sameBlockLocation = (
  left: PageBlockLocation | undefined,
  right: PageBlockLocation
): boolean =>
  left !== undefined &&
  left.pageIndex === right.pageIndex &&
  left.endPageIndex === right.endPageIndex &&
  left.displayPageNumber === right.displayPageNumber &&
  left.endDisplayPageNumber === right.endDisplayPageNumber &&
  left.sectionIndex === right.sectionIndex &&
  left.sectionPageIndex === right.sectionPageIndex;

export const createLayoutIntrospector = (
  input: LayoutIntrospectorInput
): InternalLayoutIntrospector => {
  const {
    blockEndPages,
    blockPages,
    blockTops,
    converged,
    heights,
    iterations,
    keys,
    markersByKey,
    pages,
    placedInsertionPages,
    previousLocations,
    settings,
  } = input;
  const pageCount = pages.length;
  const displayNumbers = computeDisplayPageNumbers(pages, settings);
  const locations = new Map<string, PageBlockLocation>();

  const makeLocation = (
    key: string,
    startPage: number,
    endPage: number
  ): PageBlockLocation => {
    const clampedStart = Math.max(0, Math.min(pageCount - 1, startPage));
    const clampedEnd = Math.max(clampedStart, Math.min(pageCount - 1, endPage));
    const page = pages[clampedStart];
    const candidate: PageBlockLocation = Object.freeze({
      displayPageNumber:
        pageCount > 0 ? (displayNumbers[clampedStart] ?? null) : null,
      endDisplayPageNumber:
        pageCount > 0 ? (displayNumbers[clampedEnd] ?? null) : null,
      endPageIndex: clampedEnd,
      pageIndex: clampedStart,
      sectionIndex: page?.sectionIndex ?? 0,
      sectionPageIndex: page?.sectionPageIndex ?? 0,
    });
    const prev = previousLocations?.get(key);

    return prev && sameBlockLocation(prev, candidate) ? prev : candidate;
  };

  if (pageCount > 0) {
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];

      if (!key) continue;
      const startPage = Math.max(
        0,
        Math.min(pageCount - 1, blockPages[i] ?? 0)
      );
      let endPage = blockEndPages?.[i] ?? startPage;

      if (blockEndPages === undefined && blockTops && heights) {
        const top = blockTops[i];
        const height = heights[i];

        if (top !== undefined && height !== undefined && height > 0) {
          const bottom = top + height;
          const startLayout = pages[startPage];
          const startLimit = startLayout
            ? startLayout.top +
              startLayout.contentRect.top +
              startLayout.contentRect.height
            : Number.POSITIVE_INFINITY;

          if (bottom > startLimit + 0.5) {
            while (endPage + 1 < pageCount) {
              const nextPage = pages[endPage + 1];

              if (!nextPage || bottom <= nextPage.top + 0.5) break;
              endPage += 1;
            }
          }
        }
      }

      locations.set(key, makeLocation(key, startPage, endPage));
    }

    if (placedInsertionPages) {
      for (const [id, pIdx] of placedInsertionPages) {
        locations.set(id, makeLocation(id, pIdx, pIdx));
      }
    }
  }

  // Build O(1) per-page running marker lookup tables ('first' and 'last' policies)
  // carrying forward the last seen value across subsequent pages.
  const pageFirstRaw: Array<Map<string, string>> = Array.from(
    { length: pageCount },
    () => new Map()
  );
  const pageLastRaw: Array<Map<string, string>> = Array.from(
    { length: pageCount },
    () => new Map()
  );

  if (markersByKey && markersByKey.size > 0 && pageCount > 0) {
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];

      if (!key) continue;
      const markers = markersByKey.get(key);

      if (!markers || markers.length === 0) continue;
      const pIdx = Math.max(0, Math.min(pageCount - 1, blockPages[i] ?? 0));
      const firstMap = pageFirstRaw[pIdx];
      const lastMap = pageLastRaw[pIdx];

      for (const marker of markers) {
        if (!firstMap.has(marker.kind)) {
          firstMap.set(marker.kind, marker.value);
        }
        lastMap.set(marker.kind, marker.value);
      }
    }
  }

  const runningFirst = new Array<Map<string, string>>(pageCount);
  const runningLast = new Array<Map<string, string>>(pageCount);
  const carry = new Map<string, string>();

  for (let p = 0; p < pageCount; p += 1) {
    const firstOut = new Map(carry);
    const lastOut = new Map(carry);

    for (const [kind, val] of pageFirstRaw[p]) {
      firstOut.set(kind, val);
    }
    for (const [kind, val] of pageLastRaw[p]) {
      lastOut.set(kind, val);
      carry.set(kind, val);
    }

    runningFirst[p] = firstOut;
    runningLast[p] = lastOut;
  }

  return Object.freeze({
    _locations: locations,
    _runningFirst: runningFirst,
    _runningLast: runningLast,
    converged,
    getDisplayPageNumber: (pageIndex: number): number | null => {
      if (
        !Number.isSafeInteger(pageIndex) ||
        pageIndex < 0 ||
        pageIndex >= pageCount
      ) {
        return null;
      }

      return displayNumbers[pageIndex] ?? null;
    },
    getPageOfBlock: (key: string): PageBlockLocation | null =>
      locations.get(key) ?? null,
    getRunningMarker: (
      pageIndex: number,
      kind: string,
      policy: PageRunningMarkerPolicy = 'first'
    ): string | null => {
      if (
        !Number.isSafeInteger(pageIndex) ||
        pageIndex < 0 ||
        pageIndex >= pageCount
      ) {
        return null;
      }

      const table =
        policy === 'last' ? runningLast[pageIndex] : runningFirst[pageIndex];

      return table?.get(kind) ?? null;
    },
    iterations,
    pageCount,
  });
};

const sameStringMap = (
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>
): boolean => {
  if (left.size !== right.size) return false;
  for (const [k, v] of left) {
    if (right.get(k) !== v) return false;
  }

  return true;
};

export const sameLayoutIntrospector = (
  left: InternalLayoutIntrospector | null,
  right: InternalLayoutIntrospector | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.pageCount !== right.pageCount ||
    left._locations.size !== right._locations.size ||
    left._runningFirst.length !== right._runningFirst.length
  ) {
    return false;
  }

  for (const [key, loc] of left._locations) {
    const other = right._locations.get(key);

    if (!other || !sameBlockLocation(loc, other)) {
      return false;
    }
  }

  for (let p = 0; p < left._runningFirst.length; p += 1) {
    if (
      !sameStringMap(left._runningFirst[p], right._runningFirst[p]) ||
      !sameStringMap(left._runningLast[p], right._runningLast[p])
    ) {
      return false;
    }
  }

  return true;
};

const sameLineBreaks = (
  left: readonly PageLineBreak[],
  right: readonly PageLineBreak[]
): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];

    if (
      a.blockKey !== b.blockKey ||
      a.lineIndex !== b.lineIndex ||
      a.pageIndex !== b.pageIndex ||
      a.breakOffset !== b.breakOffset ||
      Math.abs(a.gapHeight - b.gapHeight) > 0.5 ||
      Math.abs(a.targetTop - b.targetTop) > 0.5
    ) {
      return false;
    }
  }

  return true;
};

const collectMarkersMap = (
  blocks: readonly PageFlowBlock[]
): Map<string, readonly PageFlowMarker[]> => {
  const markers = new Map<string, readonly PageFlowMarker[]>();

  for (const block of blocks) {
    if (block.markers && block.markers.length > 0) {
      markers.set(block.key, block.markers);
    }
  }

  return markers;
};

/**
 * Run bounded fixed-point flow pagination convergence (`MAX_ITERS = 5`).
 *
 * Calls `measure(prevIntrospector, iteration)` on each pass until layout sheet
 * geometry, block page assignments, running markers, and line breaks reach an
 * exact fixed point, or terminates cleanly at `maxIterations` with
 * `converged: false`.
 */
export const convergePageLayout = (
  options: ConvergePageLayoutOptions
): ConvergePageLayoutOutput => {
  const settings = options.settings ?? DEFAULT_PAGE_SETTINGS;
  const pageGap = options.pageGap ?? DEFAULT_PAGE_GAP;
  const maxIterations = Math.min(
    MAX_LAYOUT_INTROSPECTION_ITERS,
    Math.max(
      1,
      Math.floor(options.maxIterations ?? MAX_LAYOUT_INTROSPECTION_ITERS)
    )
  );
  const metrics = resolvePageMetrics(settings, pageGap);

  let prevIntrospector: InternalLayoutIntrospector | null = null;
  let prevSnapshot: PageLayoutSnapshot | null = null;
  let prevLineBreaks: readonly PageLineBreak[] = [];

  for (let iter = 1; iter <= maxIterations; iter += 1) {
    const blocks = options.measure(prevIntrospector, iter - 1);
    const useFlow = hasFlowBlockExtensions(blocks);
    const slice = useFlow
      ? computeFlowPageBreaks(blocks, metrics, settings, options.budget)
      : computePageBreaks(blocks, metrics, settings);
    const flowSlice = isFlowPageSliceResult(slice) ? slice : null;
    const lineBreaks: readonly PageLineBreak[] = flowSlice?.lineBreaks ?? [];
    const placedInsertionPages = flowSlice?.placedInsertionPages;
    const blockEndPages = flowSlice?.blockEndPages;
    const markersByKey = collectMarkersMap(blocks);

    const candidateSnapshot = buildPageLayoutSnapshot(
      slice.pages.length,
      settings,
      pageGap,
      slice.pages,
      true,
      { converged: false, iterations: iter }
    );
    const candidateIntrospector = createLayoutIntrospector({
      blockEndPages,
      blockPages: slice.blockPages,
      blockTops: slice.blockTops,
      converged: false,
      heights: slice.heights,
      iterations: iter,
      keys: slice.keys,
      markersByKey,
      pages: slice.pages,
      placedInsertionPages,
      previousLocations: prevIntrospector?._locations,
      settings,
    });

    const isConverged =
      prevSnapshot !== null &&
      prevIntrospector !== null &&
      samePageLayoutSnapshot(prevSnapshot, candidateSnapshot, {
        ignoreConvergenceMeta: true,
      }) &&
      sameLayoutIntrospector(prevIntrospector, candidateIntrospector) &&
      sameLineBreaks(prevLineBreaks, lineBreaks);

    if (isConverged) {
      const convergedSnapshot = buildPageLayoutSnapshot(
        slice.pages.length,
        settings,
        pageGap,
        slice.pages,
        true,
        { converged: true, iterations: iter }
      );
      const convergedIntrospector = createLayoutIntrospector({
        blockEndPages,
        blockPages: slice.blockPages,
        blockTops: slice.blockTops,
        converged: true,
        heights: slice.heights,
        iterations: iter,
        keys: slice.keys,
        markersByKey,
        pages: slice.pages,
        placedInsertionPages,
        previousLocations: candidateIntrospector._locations,
        settings,
      });

      return Object.freeze({
        converged: true,
        introspector: convergedIntrospector,
        iterations: iter,
        lineBreaks: Object.freeze(lineBreaks.slice()),
        snapshot: convergedSnapshot,
      });
    }

    prevSnapshot = candidateSnapshot;
    prevIntrospector = candidateIntrospector;
    prevLineBreaks = lineBreaks;
  }

  if (!prevIntrospector || !prevSnapshot) {
    throw new Error('Pagination convergence produced no layout snapshot.');
  }

  return Object.freeze({
    converged: false,
    introspector: prevIntrospector,
    iterations: maxIterations,
    lineBreaks: Object.freeze(prevLineBreaks.slice()),
    snapshot: prevSnapshot,
  });
};
