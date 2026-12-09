/**
 * Pure-TS mutable Order-Statistic B-Tree (branching factor `MIN_DEGREE = 16`,
 * max 31 keys per node; height <= 4 past 1,000,000 entries).
 *
 * Provides O(log N) insert/delete with exact rank queries, O(log N + K) range
 * slicing, and O(log N) min/max lookup for `sortTopK` and `aggregate` multisets.
 */

const MIN_DEGREE = 16;
const MAX_KEYS = MIN_DEGREE * 2 - 1;
const MIN_KEYS = MIN_DEGREE - 1;

interface BTreeNode<T> {
  children: Array<BTreeNode<T>> | null;
  keys: T[];
  size: number;
}

const createLeaf = <T>(): BTreeNode<T> => ({
  children: null,
  keys: [],
  size: 0,
});

const recomputeSize = <T>(node: BTreeNode<T>): void => {
  let total = node.keys.length;

  if (node.children !== null) {
    for (const child of node.children) {
      total += child.size;
    }
  }
  node.size = total;
};

export interface IvmWorkCounter {
  comparisons: number;
  intervalProbes: number;
  joinProbes: number;
}

export class OrderStatBTree<T> {
  private readonly compareFn: (left: T, right: T) => number;
  private readonly counter: IvmWorkCounter | undefined;
  private root: BTreeNode<T> = createLeaf<T>();

  constructor(
    compare: (left: T, right: T) => number,
    counter?: IvmWorkCounter
  ) {
    this.compareFn = compare;
    this.counter = counter;
  }

  get size(): number {
    return this.root.size;
  }

  clear(): void {
    this.root = createLeaf<T>();
  }

  private cmp(a: T, b: T): number {
    if (this.counter !== undefined) {
      this.counter.comparisons += 1;
    }

    return this.compareFn(a, b);
  }

  private findIndex(
    keys: readonly T[],
    target: T
  ): { exact: boolean; idx: number } {
    let lo = 0;
    let hi = keys.length;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const c = this.cmp(keys[mid], target);

      if (c === 0) return { exact: true, idx: mid };
      if (c < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    return { exact: false, idx: lo };
  }

  private splitChild(parent: BTreeNode<T>, childIdx: number): void {
    const parentChildren = parent.children;

    if (parentChildren === null) return;
    const child = parentChildren[childIdx];
    const mid = MIN_DEGREE - 1;
    const median = child.keys[mid];
    const right: BTreeNode<T> = {
      children:
        child.children !== null ? child.children.splice(MIN_DEGREE) : null,
      keys: child.keys.splice(mid + 1),
      size: 0,
    };

    child.keys.pop();
    recomputeSize(child);
    recomputeSize(right);

    parent.keys.splice(childIdx, 0, median);
    parentChildren.splice(childIdx + 1, 0, right);
    recomputeSize(parent);
  }

  /**
   * Inserts `item` (or replaces an equal entry) and returns `{ inserted, rank }`
   * where `rank` is the 0-based position of `item` after the operation.
   */
  insert(item: T): { inserted: boolean; rank: number } {
    if (this.root.keys.length === MAX_KEYS) {
      const nextRoot: BTreeNode<T> = {
        children: [this.root],
        keys: [],
        size: this.root.size,
      };

      this.splitChild(nextRoot, 0);
      this.root = nextRoot;
    }

    return this.insertNonFull(this.root, item, 0);
  }

  private insertNonFull(
    node: BTreeNode<T>,
    item: T,
    rankOffset: number
  ): { inserted: boolean; rank: number } {
    const { exact, idx } = this.findIndex(node.keys, item);

    if (exact) {
      node.keys[idx] = item;
      let rank = rankOffset + idx;

      if (node.children !== null) {
        for (let i = 0; i <= idx; i += 1) {
          rank += node.children[i].size;
        }
      }

      return { inserted: false, rank };
    }

    const { children } = node;

    if (children === null) {
      node.keys.splice(idx, 0, item);
      node.size += 1;

      return { inserted: true, rank: rankOffset + idx };
    }

    let childIdx = idx;

    if (children[childIdx].keys.length === MAX_KEYS) {
      this.splitChild(node, childIdx);
      const c = this.cmp(node.keys[childIdx], item);

      if (c === 0) {
        node.keys[childIdx] = item;
        let rank = rankOffset + childIdx;

        for (let i = 0; i <= childIdx; i += 1) {
          rank += children[i].size;
        }

        return { inserted: false, rank };
      }
      if (c < 0) {
        childIdx += 1;
      }
    }

    let childRankOffset = rankOffset + childIdx;

    for (let i = 0; i < childIdx; i += 1) {
      childRankOffset += children[i].size;
    }

    const result = this.insertNonFull(
      children[childIdx],
      item,
      childRankOffset
    );

    if (result.inserted) {
      node.size += 1;
    }

    return result;
  }

  /**
   * Deletes the entry matching `target` (by `compare`) and returns its 0-based
   * rank prior to deletion, or `-1` if absent.
   */
  delete(target: T): number {
    const rank = this.deleteFromNode(this.root, target, 0);

    if (this.root.keys.length === 0 && this.root.children !== null) {
      this.root = this.root.children[0];
    }

    return rank;
  }

  private getPredecessor(node: BTreeNode<T>): T {
    let cur = node;

    while (cur.children !== null) {
      const last = cur.children.at(-1);

      if (last === undefined) break;
      cur = last;
    }

    return cur.keys.at(-1) as T;
  }

  private getSuccessor(node: BTreeNode<T>): T {
    let cur = node;

    while (cur.children !== null) {
      cur = cur.children[0];
    }

    return cur.keys[0];
  }

  private mergeChildren(node: BTreeNode<T>, idx: number): void {
    const { children } = node;

    if (children === null) return;
    const left = children[idx];
    const right = children[idx + 1];
    const [sep] = node.keys.splice(idx, 1);

    left.keys.push(sep, ...right.keys);
    if (left.children !== null && right.children !== null) {
      left.children.push(...right.children);
    }
    children.splice(idx + 1, 1);
    recomputeSize(left);
    recomputeSize(node);
  }

  private ensureChildHasSpare(node: BTreeNode<T>, childIdx: number): number {
    const { children } = node;

    if (children === null || children[childIdx].keys.length > MIN_KEYS) {
      return childIdx;
    }

    if (childIdx > 0 && children[childIdx - 1].keys.length > MIN_KEYS) {
      const child = children[childIdx];
      const left = children[childIdx - 1];
      const borrowedKey = left.keys.pop();

      if (borrowedKey !== undefined) {
        child.keys.unshift(node.keys[childIdx - 1]);
        node.keys[childIdx - 1] = borrowedKey;
      }
      if (child.children !== null && left.children !== null) {
        const borrowedChild = left.children.pop();

        if (borrowedChild !== undefined) {
          child.children.unshift(borrowedChild);
        }
      }
      recomputeSize(left);
      recomputeSize(child);

      return childIdx;
    }

    if (
      childIdx + 1 < children.length &&
      children[childIdx + 1].keys.length > MIN_KEYS
    ) {
      const child = children[childIdx];
      const right = children[childIdx + 1];
      const borrowedKey = right.keys.shift();

      if (borrowedKey !== undefined) {
        child.keys.push(node.keys[childIdx]);
        node.keys[childIdx] = borrowedKey;
      }
      if (child.children !== null && right.children !== null) {
        const borrowedChild = right.children.shift();

        if (borrowedChild !== undefined) {
          child.children.push(borrowedChild);
        }
      }
      recomputeSize(right);
      recomputeSize(child);

      return childIdx;
    }

    if (childIdx + 1 < children.length) {
      this.mergeChildren(node, childIdx);

      return childIdx;
    }

    this.mergeChildren(node, childIdx - 1);

    return childIdx - 1;
  }

  private deleteFromNode(
    node: BTreeNode<T>,
    target: T,
    rankOffset: number
  ): number {
    const { exact, idx } = this.findIndex(node.keys, target);
    const { children } = node;

    if (exact) {
      if (children === null) {
        node.keys.splice(idx, 1);
        node.size -= 1;

        return rankOffset + idx;
      }

      let foundRank = rankOffset + idx;

      for (let i = 0; i <= idx; i += 1) {
        foundRank += children[i].size;
      }

      const leftChild = children[idx];
      const rightChild = children[idx + 1];

      if (leftChild.keys.length > MIN_KEYS) {
        const pred = this.getPredecessor(leftChild);

        node.keys[idx] = pred;
        this.deleteFromNode(leftChild, pred, 0);
        node.size -= 1;

        return foundRank;
      }

      if (rightChild.keys.length > MIN_KEYS) {
        const succ = this.getSuccessor(rightChild);

        node.keys[idx] = succ;
        this.deleteFromNode(rightChild, succ, 0);
        node.size -= 1;

        return foundRank;
      }

      this.mergeChildren(node, idx);
      const merged = children[idx];
      const innerRank = this.deleteFromNode(merged, target, 0);

      if (innerRank !== -1) {
        node.size -= 1;
      }

      return innerRank === -1 ? -1 : foundRank;
    }

    if (children === null) return -1;

    const childIdx = this.ensureChildHasSpare(node, idx);
    let childRankOffset = rankOffset + childIdx;

    for (let i = 0; i < childIdx; i += 1) {
      childRankOffset += children[i].size;
    }

    const removedRank = this.deleteFromNode(
      children[childIdx],
      target,
      childRankOffset
    );

    if (removedRank !== -1) {
      node.size -= 1;
    }

    return removedRank;
  }

  /** Returns the minimum entry in O(log N), or `undefined` when empty. */
  min(): T | undefined {
    let cur = this.root;

    if (cur.size === 0) return undefined;
    while (cur.children !== null) {
      cur = cur.children[0];
    }

    return cur.keys[0];
  }

  /** Returns the maximum entry in O(log N), or `undefined` when empty. */
  max(): T | undefined {
    let cur = this.root;

    if (cur.size === 0) return undefined;
    while (cur.children !== null) {
      const last = cur.children.at(-1);

      if (last === undefined) break;
      cur = last;
    }

    return cur.keys.at(-1);
  }

  /** Reads `[offset, offset + limit)` in O(log N + K) time. */
  slice(offset: number, limit: number): T[] {
    if (limit <= 0 || offset >= this.root.size) return [];
    const start = Math.max(0, offset);
    const end = Math.min(this.root.size, start + limit);
    const out: T[] = [];

    this.collectRange(this.root, 0, start, end, out);

    return out;
  }

  private collectRange(
    node: BTreeNode<T>,
    nodeStart: number,
    start: number,
    end: number,
    out: T[]
  ): void {
    if (nodeStart >= end || nodeStart + node.size <= start) return;

    const { children } = node;

    if (children === null) {
      const from = Math.max(0, start - nodeStart);
      const to = Math.min(node.keys.length, end - nodeStart);

      for (let i = from; i < to; i += 1) {
        out.push(node.keys[i]);
      }

      return;
    }

    let cursor = nodeStart;

    for (let i = 0; i < node.keys.length; i += 1) {
      const child = children[i];

      if (cursor + child.size > start && cursor < end) {
        this.collectRange(child, cursor, start, end, out);
      }
      cursor += child.size;

      if (cursor >= end) return;
      if (cursor >= start) {
        out.push(node.keys[i]);
      }
      cursor += 1;
      if (cursor >= end) return;
    }

    const lastChild = children[node.keys.length];

    if (cursor + lastChild.size > start && cursor < end) {
      this.collectRange(lastChild, cursor, start, end, out);
    }
  }
}

/** Reference-counted ordered multiset backed by `OrderStatBTree` for O(log M) `min`/`max` retraction. */
export class OrderedMultiset<T> {
  private readonly counts = new Map<string, { count: number; value: T }>();
  private readonly encodeKey: (value: T) => string;
  private readonly tree: OrderStatBTree<T>;

  constructor(
    compare: (left: T, right: T) => number,
    encodeKey: (value: T) => string,
    counter?: IvmWorkCounter
  ) {
    this.tree = new OrderStatBTree(compare, counter);
    this.encodeKey = encodeKey;
  }

  add(value: T, weight: number): void {
    if (weight === 0) return;
    const key = this.encodeKey(value);
    const existing = this.counts.get(key);

    if (existing === undefined) {
      if (weight > 0) {
        this.counts.set(key, { count: weight, value });
        this.tree.insert(value);
      }

      return;
    }

    const nextCount = existing.count + weight;

    if (nextCount <= 0) {
      this.counts.delete(key);
      this.tree.delete(existing.value);
    } else {
      existing.count = nextCount;
    }
  }

  min(): T | undefined {
    return this.tree.min();
  }

  max(): T | undefined {
    return this.tree.max();
  }

  clear(): void {
    this.counts.clear();
    this.tree.clear();
  }
}
