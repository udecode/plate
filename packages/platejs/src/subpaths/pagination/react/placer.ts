import type { Point } from '../../../core/types';
import type { BlockPlacer, BlockRect } from '../../../dom/contracts';
import type { FlowSolverResult } from '../../../pagination/solver';
import type { PageSliceState } from './types';

/**
 * Creates a `BlockPlacer` from a pure headless `FlowSolverResult` (`solvePages`).
 * Supports single-column and non-monotonic multi-column Y layouts via page-band
 * lookup plus per-page block sweep.
 */
export function createSolverBlockPlacer(result: FlowSolverResult): BlockPlacer {
  const { pages, placements, totalHeight } = result;
  const placementByIndex = new Map<number, (typeof placements)[number]>();
  for (const p of placements) {
    placementByIndex.set(p.blockIndex, p);
  }

  const rectOf = (index: number): BlockRect => {
    const p = placementByIndex.get(index);
    if (!p) return { height: 0, left: 0, top: 0, width: 0 };
    return {
      height: p.height,
      left: p.left,
      top: p.top,
      width: p.width,
    };
  };

  const rangeFor = (top: number, bottom: number): readonly [number, number] => {
    if (pages.length === 0 || placements.length === 0) return [0, -1];
    // Binary search first page whose bottom >= top
    let lo = 0;
    let hi = pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const p = pages[mid];
      if (p.top + p.height < top) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    let minBlock = Number.POSITIVE_INFINITY;
    let maxBlock = -1;
    for (let pi = lo; pi < pages.length; pi += 1) {
      const page = pages[pi];
      if (page.top > bottom && maxBlock >= 0) break;
      for (const bi of page.blockIndices) {
        const pl = placementByIndex.get(bi);
        if (!pl) continue;
        const plBottom = pl.top + Math.max(1, pl.height);
        if (plBottom >= top && pl.top <= bottom) {
          if (bi < minBlock) minBlock = bi;
          if (bi > maxBlock) maxBlock = bi;
        }
      }
    }

    if (maxBlock < 0) {
      const firstPage = pages[Math.min(lo, pages.length - 1)];
      if (!firstPage || firstPage.blockIndices.length === 0) return [0, -1];
      return [
        firstPage.blockIndices[0],
        firstPage.blockIndices.at(-1) ?? firstPage.blockIndices[0],
      ];
    }
    return [minBlock, maxBlock];
  };

  const reveal = (point: Point): BlockRect | null => {
    const idx = point.path[0];
    if (typeof idx !== 'number' || !placementByIndex.has(idx)) return null;
    return rectOf(idx);
  };

  return {
    rangeFor,
    rectOf,
    reveal,
    totalHeight: () => totalHeight,
  };
}

/**
 * Adapts a `PageSliceState` (from native or virtualized layout pass) into a
 * frozen `BlockPlacer` consumed by toroidal virtualization.
 */
export function createSliceStateBlockPlacer(
  state: PageSliceState,
  contentLeft: number,
  contentWidth: number,
  totalHeightPx: number
): BlockPlacer {
  const count = state.blockTops.length;

  const rectOf = (index: number): BlockRect => {
    if (index < 0 || index >= count) {
      return { height: 0, left: contentLeft, top: 0, width: contentWidth };
    }
    return {
      height: state.heights[index] ?? 0,
      left: contentLeft,
      top: state.blockTops[index] ?? 0,
      width: contentWidth,
    };
  };

  const rangeFor = (top: number, bottom: number): readonly [number, number] => {
    if (count === 0) return [0, -1];
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const bBottom = (state.blockTops[mid] ?? 0) + (state.heights[mid] ?? 0);
      if (bBottom < top) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    let end = lo;
    while (end + 1 < count && (state.blockTops[end + 1] ?? 0) <= bottom) {
      end += 1;
    }
    return [lo, end];
  };

  const reveal = (point: Point): BlockRect | null => {
    const idx = point.path[0];
    if (typeof idx !== 'number' || idx < 0 || idx >= count) return null;
    return rectOf(idx);
  };

  return {
    rangeFor,
    rectOf,
    reveal,
    totalHeight: () => totalHeightPx,
  };
}
