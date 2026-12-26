import type { Point } from '../../../core/types';
import type { BlockPlacer, BlockRect } from '../../../dom/contracts';
import type { FlowSolverResult } from '../../../pagination/solver';

/**
 * Creates a `BlockPlacer` from a pure headless `FlowSolverResult` (`solvePages`).
 * Supports single-column and non-monotonic multi-column Y layouts via page-band
 * binary search plus per-page block sweep.
 */
export function createSolverBlockPlacer(result: FlowSolverResult): BlockPlacer {
  const { pages, placements, totalHeight } = result;
  const dense =
    placements.length > 0 &&
    placements[0]?.blockIndex === 0 &&
    placements.at(-1)?.blockIndex === placements.length - 1;
  let placementByIndex: Map<number, (typeof placements)[number]> | null = null;
  const getPlacement = (index: number) => {
    if (dense) {
      if (index < 0 || index >= placements.length) return undefined;
      const p = placements[index];
      if (p && p.blockIndex === index) return p;
    }
    if (!placementByIndex) {
      placementByIndex = new Map();
      for (const p of placements) placementByIndex.set(p.blockIndex, p);
    }
    return placementByIndex.get(index);
  };

  const rectOf = (index: number): BlockRect => {
    const p = getPlacement(index);
    return p
      ? { height: p.height, left: p.left, top: p.top, width: p.width }
      : { height: 0, left: 0, top: 0, width: 0 };
  };

  const rangeFor = (top: number, bottom: number): readonly [number, number] => {
    if (pages.length === 0 || placements.length === 0) return [0, -1];
    let lo = 0;
    let hi = pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const p = pages[mid];
      if (p.top + p.height < top) lo = mid + 1;
      else hi = mid;
    }

    let minBlock = Number.POSITIVE_INFINITY;
    let maxBlock = -1;
    for (let pi = lo; pi < pages.length; pi += 1) {
      const page = pages[pi];
      if (page.top > bottom) break;
      for (const bi of page.blockIndices) {
        const pl = getPlacement(bi);
        if (!pl) continue;
        if (pl.top + Math.max(1, pl.height) >= top && pl.top <= bottom) {
          if (bi < minBlock) minBlock = bi;
          if (bi > maxBlock) maxBlock = bi;
        }
      }
    }

    if (maxBlock < 0) {
      const firstPage = pages[Math.min(lo, pages.length - 1)];
      if (!firstPage?.blockIndices.length) return [0, -1];
      return [
        firstPage.blockIndices[0],
        firstPage.blockIndices.at(-1) ?? firstPage.blockIndices[0],
      ];
    }
    return [minBlock, maxBlock];
  };

  return {
    rangeFor,
    rectOf,
    reveal: (point: Point) => {
      const idx = point.path[0];
      return typeof idx === 'number' && getPlacement(idx) ? rectOf(idx) : null;
    },
    totalHeight: () => totalHeight,
  };
}
