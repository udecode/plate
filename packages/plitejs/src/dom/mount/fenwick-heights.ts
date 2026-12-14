/**
 * Flat `Float64Array` Fenwick (Binary Indexed) tree for virtualized block heights.
 * - `offsetOf(i)`: O(log N) prefix sum of blocks `[0, i)`
 * - `indexAt(y)`: O(log N) binary-lifted block lookup with zero sorting or Map allocations
 * - `setHeight(i, h)`: O(log N) point update
 * - `splice(i, del, ins)`: O(N) typed-array shift + linear BIT rebuild keeping strict sync with `children.length`
 */
export class FenwickHeights {
  private bit: Float64Array;
  private capacity: number;
  private heights: Float64Array;
  private _count = 0;
  private _totalHeight = 0;

  constructor(initialCapacity = 64) {
    const cap = Math.max(16, initialCapacity);

    this.capacity = cap;
    this.heights = new Float64Array(cap);
    this.bit = new Float64Array(cap + 1);
  }

  get count(): number {
    return this._count;
  }

  get totalHeight(): number {
    return this._totalHeight;
  }

  private ensureCapacity(required: number): void {
    if (required <= this.capacity) return;
    let nextCap = this.capacity;

    while (nextCap < required) nextCap *= 2;
    const nextHeights = new Float64Array(nextCap);

    nextHeights.set(this.heights.subarray(0, this._count));
    this.heights = nextHeights;
    this.bit = new Float64Array(nextCap + 1);
    this.capacity = nextCap;
  }

  private rebuildBit(): void {
    const n = this._count;
    const { bit } = this;
    const { heights } = this;

    bit.fill(0, 0, n + 1);
    let total = 0;

    for (let i = 1; i <= n; i += 1) {
      const h = heights[i - 1];

      total += h;
      bit[i] += h;
      const parent = i + (i & -i);

      if (parent <= n) {
        bit[parent] += bit[i];
      }
    }
    this._totalHeight = total;
  }

  reset(count: number, estimateAt: (index: number) => number): void {
    const n = Math.max(0, count);

    this._count = n;
    if (n === 0) {
      this._totalHeight = 0;

      return;
    }
    this.ensureCapacity(n);
    const { heights } = this;

    for (let i = 0; i < n; i += 1) {
      const h = estimateAt(i);

      heights[i] = h > 0 ? h : 1;
    }
    this.rebuildBit();
  }

  heightOf(index: number): number {
    if (index < 0 || index >= this._count) return 0;

    return this.heights[index];
  }

  /**
   * Updates height at `index` in O(log N). Returns applied delta (`0` when unchanged within tolerance).
   */
  setHeight(index: number, nextHeight: number, tolerance = 0.5): number {
    if (index < 0 || index >= this._count || nextHeight <= 0) return 0;
    const prev = this.heights[index];
    const delta = nextHeight - prev;

    if (Math.abs(delta) < tolerance) return 0;
    this.heights[index] = nextHeight;
    this._totalHeight += delta;

    const n = this._count;
    const { bit } = this;

    for (let i = index + 1; i <= n; i += i & -i) {
      bit[i] += delta;
    }

    return delta;
  }

  /** Prefix sum of heights in `[0, index)` in O(log N). */
  offsetOf(index: number): number {
    const n = index <= 0 ? 0 : index >= this._count ? this._count : index;

    if (n === 0) return 0;
    if (n === this._count) return this._totalHeight;
    let sum = 0;
    const { bit } = this;

    for (let i = n; i > 0; i -= i & -i) {
      sum += bit[i];
    }

    return sum;
  }

  /**
   * Binary-lifted Fenwick search returning the 0-based block index containing pixel offset `y`.
   * Strict O(log N), zero allocations.
   */
  indexAt(y: number): number {
    const n = this._count;

    if (n <= 0) return 0;
    if (y <= 0) return 0;
    if (y >= this._totalHeight) return n - 1;

    const { bit } = this;
    let pos = 0;
    let sum = 0;
    let step = 1;

    while (step << 1 <= n) step <<= 1;

    while (step > 0) {
      const next = pos + step;

      if (next <= n && sum + bit[next] <= y) {
        pos = next;
        sum += bit[next];
      }
      step >>= 1;
    }

    return pos >= n ? n - 1 : pos;
  }

  /**
   * Splices `deleteCount` heights at `index` and inserts `insertedHeights`,
   * keeping `count === children.length` and rebuilding the BIT in linear O(N).
   */
  splice(
    index: number,
    deleteCount: number,
    insertedHeights: readonly number[]
  ): void {
    const oldCount = this._count;
    const start = Math.max(0, Math.min(index, oldCount));
    const del = Math.max(0, Math.min(deleteCount, oldCount - start));
    const ins = insertedHeights.length;
    const nextCount = oldCount - del + ins;

    if (nextCount <= 0) {
      this._count = 0;
      this._totalHeight = 0;

      return;
    }

    this.ensureCapacity(nextCount);
    const { heights } = this;
    const tailStart = start + del;

    if (tailStart < oldCount && ins !== del) {
      heights.copyWithin(start + ins, tailStart, oldCount);
    }
    for (let i = 0; i < ins; i += 1) {
      const h = insertedHeights[i];

      heights[start + i] = h > 0 ? h : 1;
    }
    this._count = nextCount;
    this.rebuildBit();
  }
}
