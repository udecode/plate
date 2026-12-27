import type { Descendant } from '../../../core';
import { measureNodeUtf16AndBytes } from '../../../core/chunk-list';

const LEAF_TARGET = 32;
const LEAF_MAX = 64;
const BRANCH_MAX = 12;
const QUANT_SCALE = 64;
const MAX_QUANT_SUM = 0x7f_ff_ff_00;

/** Multi-dimensional SumTree summary tuple for O(log N) block, height, UTF-16, and byte lookups. */
export interface HeightSummary {
  readonly blocks: number;
  readonly bytes: number;
  readonly height: number;
  readonly utf16: number;
}

const clampHeight = (h: number) => (Number.isFinite(h) && h >= 0 ? h : 0);

interface HeightNode {
  bytes: number;
  count: number;
  depth: number;
  height: number;
  isLeaf: boolean;
  utf16: number;
}

interface HeightLeaf extends HeightNode {
  bytess?: number[];
  depth: 0;
  isLeaf: true;
  /** Quantized 1/64px cumulative prefix sums when exact within Int32 range; null falls back to Float64 values. */
  prefix32: Int32Array | null;
  utf16s?: number[];
  values: number[];
}

interface HeightBranch extends HeightNode {
  children: HeightTreeNode[];
  isLeaf: false;
}

type HeightTreeNode = HeightBranch | HeightLeaf;

function buildPrefix32(values: readonly number[]): Int32Array | null {
  const n = values.length;
  const out = new Int32Array(n + 1);
  let acc = 0;
  for (let i = 0; i < n; i += 1) {
    const q = Math.round(values[i] * QUANT_SCALE);
    if (Math.abs(q / QUANT_SCALE - values[i]) > 1e-6) return null;
    acc += q;
    if (acc > MAX_QUANT_SUM) return null;
    out[i + 1] = acc;
  }
  return out;
}

const sumArr = (arr?: readonly number[]) => {
  let t = 0;
  if (arr) for (const v of arr) t += v;
  return t;
};

function makeLeaf(
  values: number[],
  utf16s?: number[],
  bytess?: number[]
): HeightLeaf {
  return {
    bytes: sumArr(bytess),
    bytess,
    count: values.length,
    depth: 0,
    height: sumArr(values),
    isLeaf: true,
    prefix32: buildPrefix32(values),
    utf16: sumArr(utf16s),
    utf16s,
    values,
  };
}

function makeBranch(children: HeightTreeNode[]): HeightBranch {
  let [count, height, utf16, bytes] = [0, 0, 0, 0];
  for (const c of children) {
    count += c.count;
    height += c.height;
    utf16 += c.utf16;
    bytes += c.bytes;
  }
  return {
    bytes,
    children,
    count,
    depth: (children[0]?.depth ?? 0) + 1,
    height,
    isLeaf: false,
    utf16,
  };
}

function buildBalancedFromLeaves(leaves: HeightLeaf[]): HeightTreeNode | null {
  if (!leaves.length) return null;
  let level: HeightTreeNode[] = leaves;
  while (level.length > 1) {
    const next: HeightTreeNode[] = [];
    for (let i = 0; i < level.length; i += 8) {
      const end = Math.min(level.length, i + 8);
      if (end - i === 1 && next.length) {
        const prev = next.at(-1) as HeightBranch;
        next[next.length - 1] = makeBranch([...prev.children, level[i]]);
      } else {
        next.push(makeBranch(level.slice(i, end)));
      }
    }
    level = next;
  }
  return level[0];
}

function buildFromHeights(
  heights: readonly number[],
  nodes?: readonly Descendant[]
): HeightTreeNode | null {
  if (heights.length === 0) return null;
  const leaves: HeightLeaf[] = [];
  for (let i = 0; i < heights.length; i += LEAF_TARGET) {
    const end = Math.min(heights.length, i + LEAF_TARGET);
    const vals: number[] = [];
    const uArr = nodes ? ([] as number[]) : undefined;
    const bArr = nodes ? ([] as number[]) : undefined;
    for (let j = i; j < end; j += 1) {
      vals.push(clampHeight(heights[j]));
      if (uArr && bArr) {
        const node = nodes?.[j];
        const [u, b] = node ? measureNodeUtf16AndBytes(node) : [0, 0];
        uArr.push(u);
        bArr.push(b);
      }
    }
    leaves.push(makeLeaf(vals, uArr, bArr));
  }
  return buildBalancedFromLeaves(leaves);
}

const wrapUniform = (kids: HeightTreeNode[]): HeightTreeNode | null =>
  kids.length <= 1 ? (kids[0] ?? null) : makeBranch(kids);

function splitTree(
  node: HeightTreeNode | null,
  index: number
): [HeightTreeNode | null, HeightTreeNode | null] {
  if (!node || index <= 0) return [null, node];
  if (index >= node.count) return [node, null];
  if (node.isLeaf) {
    const lv = node.values.slice(0, index);
    const rv = node.values.slice(index);
    return [
      lv.length
        ? makeLeaf(
            lv,
            node.utf16s?.slice(0, index),
            node.bytess?.slice(0, index)
          )
        : null,
      rv.length
        ? makeLeaf(rv, node.utf16s?.slice(index), node.bytess?.slice(index))
        : null,
    ];
  }
  let rem = index;
  const leftKids: HeightTreeNode[] = [];
  const rightKids: HeightTreeNode[] = [];
  let midLeft: HeightTreeNode | null = null;
  let midRight: HeightTreeNode | null = null;
  for (const child of node.children) {
    if (rem <= 0) rightKids.push(child);
    else if (rem >= child.count) {
      leftKids.push(child);
      rem -= child.count;
    } else {
      [midLeft, midRight] = splitTree(child, rem);
      rem = 0;
    }
  }
  return [
    joinTrees(wrapUniform(leftKids), midLeft),
    joinTrees(midRight, wrapUniform(rightKids)),
  ];
}

function joinTrees(
  left: HeightTreeNode | null,
  right: HeightTreeNode | null
): HeightTreeNode | null {
  if (!left) return right;
  if (!right) return left;
  const dl = left.depth;
  const dr = right.depth;
  if (dl === dr) {
    if (left.isLeaf && right.isLeaf && left.count + right.count <= LEAF_MAX) {
      const hasMeta = Boolean(left.utf16s || right.utf16s);
      const pad = (a: number[] | undefined, n: number) =>
        a ?? new Array<number>(n).fill(0);
      return makeLeaf(
        [...left.values, ...right.values],
        hasMeta
          ? [...pad(left.utf16s, left.count), ...pad(right.utf16s, right.count)]
          : undefined,
        hasMeta
          ? [...pad(left.bytess, left.count), ...pad(right.bytess, right.count)]
          : undefined
      );
    }
    if (
      !left.isLeaf &&
      !right.isLeaf &&
      left.children.length + right.children.length <= BRANCH_MAX
    ) {
      return makeBranch([...left.children, ...right.children]);
    }
    return makeBranch([left, right]);
  }
  const branch = (dl > dr ? left : right) as HeightBranch;
  const kids = branch.children.slice();
  const slot = dl > dr ? kids.length - 1 : 0;
  const merged =
    dl > dr
      ? joinTrees(kids[slot] ?? null, right)
      : joinTrees(left, kids[slot] ?? null);
  if (!merged) return splitOverflowBranch(kids);
  if (!merged.isLeaf && merged.depth === Math.max(dl, dr)) {
    kids.splice(slot, 1, ...merged.children);
  } else {
    kids[slot] = merged;
  }
  return splitOverflowBranch(kids);
}

function splitOverflowBranch(kids: HeightTreeNode[]): HeightTreeNode {
  if (kids.length <= BRANCH_MAX) return makeBranch(kids);
  const mid = kids.length >>> 1;
  return makeBranch([
    makeBranch(kids.slice(0, mid)),
    makeBranch(kids.slice(mid)),
  ]);
}

/**
 * Balanced B-tree HeightMap supporting O(log N) prefix offsets, binary-descended
 * scroll-to-block lookup, height updates, AND O(log N) splices (zero O(N) rebuilds).
 */
export class HeightMap {
  private root: HeightTreeNode | null = null;
  readonly initialCapacity: number;
  constructor(initialCapacity = 256) {
    this.initialCapacity = initialCapacity;
  }
  reset(newHeights: readonly number[], nodes?: readonly Descendant[]): void {
    this.root = buildFromHeights(newHeights, nodes);
  }
  get length(): number {
    return this.root?.count ?? 0;
  }
  totalHeight(): number {
    return this.root?.height ?? 0;
  }
  /** Returns the multi-dimensional SumTree summary across all blocks in O(1). */
  summary(): HeightSummary {
    const r = this.root;
    return r
      ? { blocks: r.count, bytes: r.bytes, height: r.height, utf16: r.utf16 }
      : { blocks: 0, bytes: 0, height: 0, utf16: 0 };
  }
  private descend(
    index: number,
    path?: HeightBranch[]
  ): readonly [HeightLeaf, number, number] {
    let cur = this.root as HeightTreeNode;
    let rem = index;
    let sum = 0;
    while (!cur.isLeaf) {
      path?.push(cur);
      for (const kid of cur.children) {
        if (rem < kid.count) {
          cur = kid;
          break;
        }
        rem -= kid.count;
        sum += kid.height;
      }
    }
    return [cur, rem, sum];
  }

  getHeight(index: number): number {
    if (!this.root || index < 0 || index >= this.root.count) return 0;
    const [leaf, rem] = this.descend(index);
    return leaf.values[rem] ?? 0;
  }

  setHeight(index: number, height: number): void {
    if (
      !this.root ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= this.root.count ||
      !Number.isFinite(height) ||
      height < 0
    ) {
      return;
    }
    const path: HeightBranch[] = [];
    const [cur, rem] = this.descend(index, path);
    if (Math.abs(height - cur.values[rem]) < 0.01) return;
    cur.values[rem] = height;
    cur.prefix32 = buildPrefix32(cur.values);
    cur.height = sumArr(cur.values);
    for (let i = path.length - 1; i >= 0; i -= 1) {
      path[i].height = path[i].children.reduce((s, k) => s + k.height, 0);
    }
  }

  offsetOf(index: number): number {
    if (!this.root || !Number.isFinite(index) || index <= 0) return 0;
    const clamped = Math.floor(index);
    if (clamped >= this.root.count) return this.root.height;
    const [cur, rem, base] = this.descend(clamped);
    if (cur.prefix32) return base + cur.prefix32[rem] / QUANT_SCALE;
    let sum = base;
    for (let i = 0; i < rem; i += 1) sum += cur.values[i];
    return sum;
  }

  indexAt(y: number): number {
    let cur = this.root;
    if (!cur || !Number.isFinite(y) || y <= 0) return 0;
    if (y >= cur.height) return Math.max(0, cur.count - 1);
    let remY = y;
    let idx = 0;
    while (!cur.isLeaf) {
      const kids: HeightTreeNode[] = cur.children;
      const last = kids.length - 1;
      for (let i = 0; i <= last; i += 1) {
        if (remY < kids[i].height || i === last) {
          cur = kids[i];
          break;
        }
        remY -= kids[i].height;
        idx += kids[i].count;
      }
    }
    if (cur.prefix32) {
      const targetQ = remY * QUANT_SCALE;
      let lo = 0;
      let hi = cur.values.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cur.prefix32[mid + 1] > targetQ) hi = mid;
        else lo = mid + 1;
      }
      return idx + lo;
    }
    for (let i = 0; i < cur.values.length; i += 1) {
      if (remY < cur.values[i]) return idx + i;
      remY -= cur.values[i];
    }
    return Math.max(0, this.length - 1);
  }

  splice(
    index: number,
    deleteCount: number,
    insertedHeights: readonly number[],
    insertedNodes?: readonly Descendant[]
  ): void {
    const total = this.length;
    const start = Number.isInteger(index)
      ? Math.max(0, Math.min(index, total))
      : total;
    const del = Number.isInteger(deleteCount)
      ? Math.max(0, Math.min(deleteCount, total - start))
      : 0;
    const [left, rest] = splitTree(this.root, start);
    const [, right] = splitTree(rest, del);
    const middle = buildFromHeights(insertedHeights, insertedNodes);
    this.root = joinTrees(joinTrees(left, middle), right);
  }
}
