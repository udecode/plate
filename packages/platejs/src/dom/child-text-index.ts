/** Threshold above which inline child offset queries use the O(log M) binary segment tree. */
export const CHILD_TEXT_INDEX_THRESHOLD = 64;

/**
 * Binary segment tree indexing UTF-16 lengths across blocks with >= 64 inline children
 * (PEER-03) for O(log M) offset <-> child lookup and O(log M) incremental updates.
 */
export class ChildTextIndex {
  private readonly count: number;
  private readonly size: number;
  private readonly tree: Int32Array;

  constructor(lengths: readonly number[]) {
    this.count = lengths.length;
    let size = 1;
    while (size < Math.max(1, lengths.length)) size <<= 1;
    this.size = size;
    this.tree = new Int32Array(size * 2);
    for (let i = 0; i < lengths.length; i += 1) {
      this.tree[size + i] = Math.max(0, lengths[i]);
    }
    for (let i = size - 1; i >= 1; i -= 1) {
      this.tree[i] = this.tree[i << 1] + this.tree[(i << 1) | 1];
    }
  }

  get totalLength(): number {
    return this.tree[1];
  }

  locate(offset: number): {
    readonly childIndex: number;
    readonly localOffset: number;
  } {
    if (this.count === 0 || offset <= 0) {
      return { childIndex: 0, localOffset: 0 };
    }
    if (offset >= this.tree[1]) {
      const last = this.count - 1;
      return { childIndex: last, localOffset: this.tree[this.size + last] };
    }
    let idx = 1;
    let rem = offset;
    while (idx < this.size) {
      const left = idx << 1;
      if (rem < this.tree[left]) idx = left;
      else {
        rem -= this.tree[left];
        idx = left | 1;
      }
    }
    const childIndex = Math.min(idx - this.size, this.count - 1);
    return { childIndex, localOffset: rem };
  }

  offsetOf(childIndex: number): number {
    const clamped = Math.min(this.count, Math.max(0, childIndex));
    let l = this.size;
    let r = this.size + clamped;
    let sum = 0;
    while (l < r) {
      if (l & 1) {
        sum += this.tree[l];
        l += 1;
      }
      if (r & 1) {
        r -= 1;
        sum += this.tree[r];
      }
      l >>= 1;
      r >>= 1;
    }
    return sum;
  }

  update(childIndex: number, nextLength: number): void {
    if (childIndex < 0 || childIndex >= this.count) return;
    const safeLen = Math.max(0, nextLength);
    let pos = this.size + childIndex;
    if (this.tree[pos] === safeLen) return;
    this.tree[pos] = safeLen;
    for (pos >>= 1; pos >= 1; pos >>= 1) {
      this.tree[pos] = this.tree[pos << 1] + this.tree[(pos << 1) | 1];
    }
  }
}
