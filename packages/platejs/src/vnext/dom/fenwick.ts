import { type Descendant, isElementNode, isTextNode } from '../core';

function clampHeight(h: number): number {
  return typeof h === 'number' && Number.isFinite(h) && h >= 0 ? h : 0;
}

/**
 * Float64Array Fenwick tree (Binary Indexed Tree) for O(log N) prefix-sum
 * vertical offset lookup, binary-lifted scroll-to-block index lookup, and height updates.
 */
export class FenwickHeights {
  private bit: Float64Array;
  private cap: number;
  private count = 0;
  private heights: Float64Array;

  constructor(initialCapacity = 256) {
    this.cap = Math.max(16, initialCapacity);
    this.heights = new Float64Array(this.cap);
    this.bit = new Float64Array(this.cap + 1);
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.cap) return;
    let nextCap = this.cap;
    while (nextCap < needed) nextCap *= 2;
    const nextH = new Float64Array(nextCap);
    nextH.set(this.heights.subarray(0, this.count));
    this.heights = nextH;
    this.cap = nextCap;
    this.rebuildBit();
  }

  private rebuildBit(): void {
    this.bit = new Float64Array(this.cap + 1);
    for (let i = 1; i <= this.count; i += 1) {
      this.bit[i] += this.heights[i - 1];
      const parent = i + (i & -i);
      if (parent <= this.count) this.bit[parent] += this.bit[i];
    }
  }

  reset(newHeights: readonly number[]): void {
    this.count = newHeights.length;
    if (this.count > this.cap) {
      this.cap = Math.max(16, this.count);
      this.heights = new Float64Array(this.cap);
    }
    for (let i = 0; i < this.count; i += 1) {
      this.heights[i] = clampHeight(newHeights[i]);
    }
    this.rebuildBit();
  }

  setHeight(index: number, height: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) return;
    if (typeof height !== 'number' || !Number.isFinite(height) || height < 0) {
      return;
    }
    const delta = height - this.heights[index];
    if (Math.abs(delta) < 0.01) return;
    this.heights[index] = height;
    for (let i = index + 1; i <= this.count; i += i & -i) {
      this.bit[i] += delta;
    }
  }

  getHeight(index: number): number {
    return index >= 0 && index < this.count ? this.heights[index] : 0;
  }

  offsetOf(index: number): number {
    let sum = 0;
    let i = Math.max(0, Math.min(index, this.count));
    while (i > 0) {
      sum += this.bit[i];
      i -= i & -i;
    }
    return sum;
  }

  totalHeight(): number {
    return this.offsetOf(this.count);
  }

  // O(log N) binary-lifted indexAt(y)
  indexAt(y: number): number {
    if (this.count === 0 || !Number.isFinite(y) || y <= 0) return 0;
    let idx = 0;
    let acc = 0;
    let step = 1;
    while (step <= this.count) step <<= 1;
    step >>= 1;
    while (step > 0) {
      const next = idx + step;
      if (next <= this.count && acc + this.bit[next] <= y) {
        idx = next;
        acc += this.bit[next];
      }
      step >>= 1;
    }
    return Math.min(idx, this.count - 1);
  }

  splice(
    index: number,
    deleteCount: number,
    insertedHeights: readonly number[]
  ): void {
    const start = Number.isInteger(index)
      ? Math.max(0, Math.min(index, this.count))
      : this.count;
    const del = Number.isInteger(deleteCount)
      ? Math.max(0, Math.min(deleteCount, this.count - start))
      : 0;
    const newCount = Math.max(0, this.count - del + insertedHeights.length);
    this.ensureCapacity(newCount);
    const tailStart = start + del;
    const tailLen = this.count - tailStart;
    if (tailLen > 0) {
      this.heights.copyWithin(
        start + insertedHeights.length,
        tailStart,
        this.count
      );
    }
    for (let i = 0; i < insertedHeights.length; i += 1) {
      this.heights[start + i] = clampHeight(insertedHeights[i]);
    }
    this.count = newCount;
    this.rebuildBit();
  }

  get length(): number {
    return this.count;
  }
}

export function estimateBlockHeight(
  node: Descendant,
  charsPerLine = 80,
  lineHeightPx = 24
): number {
  let textLen = 0;
  let explicitLines = 1;
  const walk = (n: Descendant) => {
    if (isTextNode(n)) {
      textLen += n.text.length;
      for (let i = 0; i < n.text.length; i += 1) {
        if (n.text.charCodeAt(i) === 10) explicitLines += 1;
      }
    } else if (isElementNode(n)) {
      for (const child of n.children) walk(child);
    }
  };
  walk(node);
  const wrappedLines = Math.ceil(textLen / Math.max(20, charsPerLine));
  const lines = Math.max(1, explicitLines, wrappedLines);
  const extra = isElementNode(node) && node.type.startsWith('h') ? 16 : 8;
  return lines * lineHeightPx + extra;
}
