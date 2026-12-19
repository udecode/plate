/** Maximum block index representable in the 24-bit packed `FoldingRegions` table (`16,777,215`). */
export const MAX_FOLD_INDEX = 0x00_ff_ff_ff;

const INDEX_MASK = 0x00_ff_ff_ff;
const FLAG_COLLAPSED = 0x01_00_00_00;
const FLAG_INCLUDE_HEADER = 0x02_00_00_00;

/** Raw sibling-range input emitted by a `FoldProvider`. */
export type FoldRangeInput = Readonly<{
  /** Inclusive end block index in the sibling array. */
  endIndex: number;
  /**
   * When `true`, hides `[startIndex..endIndex]` (for whole-block folds such as
   * code blocks, row groups, or inactive conditional branches).
   * When `false` (default), keeps `startIndex` visible as the header and hides
   * `[startIndex + 1..endIndex]`.
   */
  includeHeader?: boolean;
  /** Optional provider-defined region kind (e.g. `'heading'`, `'indent'`, `'code'`). */
  kind?: string;
  /** Inclusive start (header) block index in the sibling array. */
  startIndex: number;
}>;

/** Neutral disjoint collapsed block-index range `[startIndex..endIndex]`. */
export type FoldInterval = Readonly<{
  endIndex: number;
  startIndex: number;
}>;

/**
 * Immutable bit-packed `Uint32Array` table of sanitized, properly nested
 * sibling folding regions with parent pointers and O(log R) queries.
 */
export type FoldingRegions = Readonly<{
  /** Return enclosing region indices from outermost to innermost covering `blockIndex` (`O(log R + D)`). */
  findEnclosingRegions: (blockIndex: number) => readonly number[];
  /** Return region indices whose hidden range `[hideStart..hideEnd]` covers `blockIndex`, outer to inner. */
  findHidingRegions: (blockIndex: number) => readonly number[];
  /** Return the innermost region covering `blockIndex`, or `-1` (`O(log R + D)`). */
  findInnermostRegion: (blockIndex: number) => number;
  /** Return the region whose header starts at `startIndex`, or `-1` (`O(log R)`). */
  findRegionAtStart: (startIndex: number) => number;
  /** Return strictly disjoint outermost collapsed hidden intervals `[hideStart..hideEnd]`. */
  getCollapsedIntervals: () => readonly FoldInterval[];
  /** Nesting depth (`0` for top-level regions). */
  getDepth: (regionIndex: number) => number;
  /** Inclusive end block index of `regionIndex`. */
  getEndIndex: (regionIndex: number) => number;
  /** Inclusive hidden sibling range `[hideStart, hideEnd]` of `regionIndex`. */
  getHiddenRange: (regionIndex: number) => readonly [number, number];
  /** Optional kind string of `regionIndex`. */
  getKind: (regionIndex: number) => string | undefined;
  /** Parent region index, or `-1` if top-level. */
  getParentIndex: (regionIndex: number) => number;
  /** Header (start) block index of `regionIndex`. */
  getStartIndex: (regionIndex: number) => number;
  /** Whether collapsing `regionIndex` hides `startIndex` itself. */
  includesHeader: (regionIndex: number) => boolean;
  /** Whether `regionIndex` is currently marked collapsed. */
  isCollapsed: (regionIndex: number) => boolean;
  /** Number of sanitized regions in this table. */
  readonly length: number;
  /** Return a new `FoldingRegions` sharing structural arrays with updated collapse bits. */
  withCollapsedSet: (
    isRegionCollapsed: (regionIndex: number) => boolean
  ) => FoldingRegions;
}>;

const EMPTY_INTERVALS: readonly FoldInterval[] = Object.freeze([]);
const EMPTY_NUMBERS: readonly number[] = Object.freeze([]);

const createFoldingRegionsInstance = (
  startAndFlags: Uint32Array,
  endIndices: Uint32Array,
  parentIndices: Int32Array,
  depths: Uint16Array,
  kindIds: Uint16Array,
  kindTable: readonly string[]
): FoldingRegions => {
  const { length } = startAndFlags;

  const assertRegionIndex = (regionIndex: number): void => {
    if (
      !Number.isInteger(regionIndex) ||
      regionIndex < 0 ||
      regionIndex >= length
    ) {
      throw new RangeError(
        `FoldingRegions index ${String(regionIndex)} out of bounds [0..${length - 1}].`
      );
    }
  };

  const getStartIndex = (regionIndex: number): number => {
    assertRegionIndex(regionIndex);

    return startAndFlags[regionIndex] & INDEX_MASK;
  };

  const getEndIndex = (regionIndex: number): number => {
    assertRegionIndex(regionIndex);

    return endIndices[regionIndex] & INDEX_MASK;
  };

  const includesHeader = (regionIndex: number): boolean => {
    assertRegionIndex(regionIndex);

    return (startAndFlags[regionIndex] & FLAG_INCLUDE_HEADER) !== 0;
  };

  const isCollapsed = (regionIndex: number): boolean => {
    assertRegionIndex(regionIndex);

    return (startAndFlags[regionIndex] & FLAG_COLLAPSED) !== 0;
  };

  const getHiddenRange = (regionIndex: number): readonly [number, number] => {
    assertRegionIndex(regionIndex);
    const start = startAndFlags[regionIndex] & INDEX_MASK;
    const end = endIndices[regionIndex] & INDEX_MASK;
    const inc = (startAndFlags[regionIndex] & FLAG_INCLUDE_HEADER) !== 0;

    return Object.freeze([inc ? start : start + 1, end] as const);
  };

  const getParentIndex = (regionIndex: number): number => {
    assertRegionIndex(regionIndex);

    return parentIndices[regionIndex];
  };

  const getDepth = (regionIndex: number): number => {
    assertRegionIndex(regionIndex);

    return depths[regionIndex];
  };

  const getKind = (regionIndex: number): string | undefined => {
    assertRegionIndex(regionIndex);
    const id = kindIds[regionIndex];

    return id === 0 ? undefined : kindTable[id - 1];
  };

  const findRegionAtStart = (startIndex: number): number => {
    if (length === 0 || !Number.isInteger(startIndex) || startIndex < 0) {
      return -1;
    }

    let lo = 0;
    let hi = length - 1;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const midStart = startAndFlags[mid] & INDEX_MASK;

      if (midStart === startIndex) return mid;
      if (midStart < startIndex) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    return -1;
  };

  const findInnermostRegion = (blockIndex: number): number => {
    if (length === 0 || !Number.isInteger(blockIndex) || blockIndex < 0) {
      return -1;
    }

    // Upper-bound search for rightmost region with startIndex <= blockIndex.
    let lo = 0;
    let hi = length;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const midStart = startAndFlags[mid] & INDEX_MASK;

      if (midStart <= blockIndex) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    let r = lo - 1;

    while (r >= 0) {
      if ((endIndices[r] & INDEX_MASK) >= blockIndex) {
        return r;
      }
      r = parentIndices[r];
    }

    return -1;
  };

  const findEnclosingRegions = (blockIndex: number): readonly number[] => {
    let r = findInnermostRegion(blockIndex);

    if (r === -1) return EMPTY_NUMBERS;

    const chain: number[] = [];

    while (r >= 0) {
      chain.push(r);
      r = parentIndices[r];
    }
    chain.reverse();

    return Object.freeze(chain);
  };

  const findHidingRegions = (blockIndex: number): readonly number[] => {
    let r = findInnermostRegion(blockIndex);

    if (r === -1) return EMPTY_NUMBERS;

    const chain: number[] = [];

    while (r >= 0) {
      const start = startAndFlags[r] & INDEX_MASK;
      const inc = (startAndFlags[r] & FLAG_INCLUDE_HEADER) !== 0;
      const hideStart = inc ? start : start + 1;

      if (
        blockIndex >= hideStart &&
        blockIndex <= (endIndices[r] & INDEX_MASK)
      ) {
        chain.push(r);
      }
      r = parentIndices[r];
    }
    if (chain.length === 0) return EMPTY_NUMBERS;
    chain.reverse();

    return Object.freeze(chain);
  };

  let cachedIntervals: readonly FoldInterval[] | null = null;

  const getCollapsedIntervals = (): readonly FoldInterval[] => {
    if (cachedIntervals !== null) return cachedIntervals;
    if (length === 0) {
      cachedIntervals = EMPTY_INTERVALS;

      return cachedIntervals;
    }

    const out: FoldInterval[] = [];
    let activeEnd = -1;

    for (let i = 0; i < length; i += 1) {
      const word = startAndFlags[i];

      if ((word & FLAG_COLLAPSED) === 0) continue;

      const start = word & INDEX_MASK;
      const end = endIndices[i] & INDEX_MASK;
      const inc = (word & FLAG_INCLUDE_HEADER) !== 0;
      const hideStart = inc ? start : start + 1;

      if (hideStart > end) continue;
      // Strictly increasing startIndex guarantees any descendant sits inside [activeStart+1..activeEnd].
      if (hideStart <= activeEnd) continue;

      out.push(Object.freeze({ endIndex: end, startIndex: hideStart }));
      activeEnd = end;
    }

    cachedIntervals = out.length === 0 ? EMPTY_INTERVALS : Object.freeze(out);

    return cachedIntervals;
  };

  const withCollapsedSet = (
    isRegionCollapsed: (regionIndex: number) => boolean
  ): FoldingRegions => {
    if (length === 0) return regions;

    let changed = false;
    const nextStartAndFlags = new Uint32Array(length);

    for (let i = 0; i < length; i += 1) {
      const prev = startAndFlags[i];
      const nextBit = isRegionCollapsed(i) ? FLAG_COLLAPSED : 0;
      const next = (prev & ~FLAG_COLLAPSED) | nextBit;

      nextStartAndFlags[i] = next;
      if (next !== prev) changed = true;
    }

    if (!changed) return regions;

    return createFoldingRegionsInstance(
      nextStartAndFlags,
      endIndices,
      parentIndices,
      depths,
      kindIds,
      kindTable
    );
  };

  const regions: FoldingRegions = Object.freeze({
    findEnclosingRegions,
    findHidingRegions,
    findInnermostRegion,
    findRegionAtStart,
    getCollapsedIntervals,
    getDepth,
    getEndIndex,
    getHiddenRange,
    getKind,
    getParentIndex,
    getStartIndex,
    includesHeader,
    isCollapsed,
    length,
    withCollapsedSet,
  });

  return regions;
};

const EMPTY_FOLDING_REGIONS = createFoldingRegionsInstance(
  new Uint32Array(0),
  new Uint32Array(0),
  new Int32Array(0),
  new Uint16Array(0),
  new Uint16Array(0),
  Object.freeze([])
);

/**
 * Sanitize and pack sibling fold ranges into a compact `Uint32Array`-backed
 * `FoldingRegions` table.
 *
 * Rules:
 * - Throws `RangeError` if any range has non-integer indices, negative `startIndex`,
 *   or `endIndex > MAX_FOLD_INDEX` (`16,777,215`).
 * - Drops empty hidden ranges (`!includeHeader && endIndex <= startIndex`, or `endIndex < startIndex`).
 * - Sorts by `(startIndex ASC, endIndex DESC)` and keeps the first (longest) region
 *   per unique `startIndex` so `startIndex` is strictly increasing.
 * - Drops crossing/partial-overlap ranges while preserving properly nested ranges and
 *   computing parent pointers and depths in a single O(R) stack pass.
 */
export const buildFoldingRegions = (
  ranges: readonly FoldRangeInput[]
): FoldingRegions => {
  if (ranges.length === 0) return EMPTY_FOLDING_REGIONS;

  const valid: Array<{
    endIndex: number;
    includeHeader: boolean;
    kind: string | undefined;
    order: number;
    startIndex: number;
  }> = [];

  for (let i = 0; i < ranges.length; i += 1) {
    const r = ranges[i];

    if (
      !Number.isInteger(r.startIndex) ||
      !Number.isInteger(r.endIndex) ||
      r.startIndex < 0 ||
      r.endIndex < 0
    ) {
      throw new RangeError(
        `FoldRangeInput indices must be non-negative integers (got [${String(r.startIndex)}..${String(r.endIndex)}]).`
      );
    }
    if (r.startIndex > MAX_FOLD_INDEX || r.endIndex > MAX_FOLD_INDEX) {
      throw new RangeError(
        `FoldRangeInput index exceeds 24-bit MAX_FOLD_INDEX (${MAX_FOLD_INDEX}).`
      );
    }

    const inc = r.includeHeader === true;

    if (r.endIndex < r.startIndex) continue;
    if (!inc && r.endIndex <= r.startIndex) continue;

    valid.push({
      endIndex: r.endIndex,
      includeHeader: inc,
      kind: r.kind,
      order: i,
      startIndex: r.startIndex,
    });
  }

  if (valid.length === 0) return EMPTY_FOLDING_REGIONS;

  // Check if already strictly ordered before sorting.
  let sorted = true;

  for (let i = 1; i < valid.length; i += 1) {
    const prev = valid[i - 1];
    const cur = valid[i];

    if (
      cur.startIndex < prev.startIndex ||
      (cur.startIndex === prev.startIndex && cur.endIndex > prev.endIndex)
    ) {
      sorted = false;
      break;
    }
  }
  if (!sorted) {
    valid.sort((a, b) => {
      if (a.startIndex !== b.startIndex) return a.startIndex - b.startIndex;
      if (a.endIndex !== b.endIndex) return b.endIndex - a.endIndex;

      return a.order - b.order;
    });
  }

  // O(R) stack pass: deduplicate equal startIndex (first/longest wins) and drop crossing overlaps.
  const kept: typeof valid = [];
  const parentOfKept: number[] = [];
  const depthOfKept: number[] = [];
  const stack: number[] = [];
  let lastStart = -1;

  for (const cur of valid) {
    if (cur.startIndex === lastStart) continue;

    while (stack.length > 0) {
      const topIdx = stack.at(-1);

      if (topIdx !== undefined && kept[topIdx].endIndex < cur.startIndex) {
        stack.pop();
      } else {
        break;
      }
    }

    if (stack.length > 0) {
      const topIdx = stack.at(-1);

      // Crossing overlap: starts inside top, extends past top -> drop cur.
      if (topIdx !== undefined && cur.endIndex > kept[topIdx].endIndex) {
        continue;
      }
    }

    const keptIdx = kept.length;
    const parentIdx = stack.at(-1) ?? -1;

    kept.push(cur);
    parentOfKept.push(parentIdx);
    depthOfKept.push(parentIdx === -1 ? 0 : depthOfKept[parentIdx] + 1);
    stack.push(keptIdx);
    lastStart = cur.startIndex;
  }

  if (kept.length === 0) return EMPTY_FOLDING_REGIONS;

  const count = kept.length;
  const startAndFlags = new Uint32Array(count);
  const endIndices = new Uint32Array(count);
  const parentIndices = new Int32Array(count);
  const depths = new Uint16Array(count);
  const kindIds = new Uint16Array(count);
  const kindToId = new Map<string, number>();
  const kindTable: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const item = kept[i];

    startAndFlags[i] =
      (item.startIndex & INDEX_MASK) |
      (item.includeHeader ? FLAG_INCLUDE_HEADER : 0);
    endIndices[i] = item.endIndex & INDEX_MASK;
    parentIndices[i] = parentOfKept[i];
    depths[i] = Math.min(0xff_ff, depthOfKept[i]);

    if (item.kind !== undefined && item.kind.length > 0) {
      let kid = kindToId.get(item.kind);

      if (kid === undefined) {
        kindTable.push(item.kind);
        kid = kindTable.length;
        kindToId.set(item.kind, kid);
      }
      kindIds[i] = kid;
    }
  }

  return createFoldingRegionsInstance(
    startAndFlags,
    endIndices,
    parentIndices,
    depths,
    kindIds,
    Object.freeze(kindTable)
  );
};
