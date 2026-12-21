import { type Descendant, isElementNode, isTextNode } from '../../../core';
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

function clampHeight(h: number): number {
  return typeof h === 'number' && Number.isFinite(h) && h >= 0 ? h : 0;
}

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

function makeLeaf(
  values: number[],
  utf16s?: number[],
  bytess?: number[]
): HeightLeaf {
  const sum = (arr?: readonly number[]) => {
    let t = 0;
    if (arr) for (const v of arr) t += v;
    return t;
  };
  return {
    bytes: sum(bytess),
    bytess,
    count: values.length,
    depth: 0,
    height: sum(values),
    isLeaf: true,
    prefix32: buildPrefix32(values),
    utf16: sum(utf16s),
    utf16s,
    values,
  };
}

function makeBranch(children: HeightTreeNode[]): HeightBranch {
  let count = 0;
  let height = 0;
  let utf16 = 0;
  let bytes = 0;
  for (const child of children) {
    count += child.count;
    height += child.height;
    utf16 += child.utf16;
    bytes += child.bytes;
  }
  const depth = (children[0]?.depth ?? 0) + 1;
  return { bytes, children, count, depth, height, isLeaf: false, utf16 };
}

function buildBalancedFromLeaves(leaves: HeightLeaf[]): HeightTreeNode | null {
  if (leaves.length === 0) return null;
  let level: HeightTreeNode[] = leaves;
  while (level.length > 1) {
    const next: HeightTreeNode[] = [];
    for (let i = 0; i < level.length; i += 8) {
      const end = Math.min(level.length, i + 8);
      if (end - i === 1 && next.length > 0) {
        const prev = next.at(-1) as HeightBranch;
        prev.children.push(level[i]);
        prev.count += level[i].count;
        prev.height += level[i].height;
        prev.utf16 += level[i].utf16;
        prev.bytes += level[i].bytes;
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

function wrapUniform(kids: HeightTreeNode[]): HeightTreeNode | null {
  if (kids.length === 0) return null;
  if (kids.length === 1) return kids[0];
  return makeBranch(kids);
}

function splitTree(
  node: HeightTreeNode | null,
  index: number
): [HeightTreeNode | null, HeightTreeNode | null] {
  if (!node || index <= 0) return [null, node];
  if (index >= node.count) return [node, null];
  if (node.isLeaf) {
    const leftVals = node.values.slice(0, index);
    const rightVals = node.values.slice(index);
    return [
      leftVals.length > 0
        ? makeLeaf(
            leftVals,
            node.utf16s?.slice(0, index),
            node.bytess?.slice(0, index)
          )
        : null,
      rightVals.length > 0
        ? makeLeaf(
            rightVals,
            node.utf16s?.slice(index),
            node.bytess?.slice(index)
          )
        : null,
    ];
  }
  let rem = index;
  const leftKids: HeightTreeNode[] = [];
  const rightKids: HeightTreeNode[] = [];
  let midLeft: HeightTreeNode | null = null;
  let midRight: HeightTreeNode | null = null;
  for (const child of node.children) {
    if (rem <= 0) {
      rightKids.push(child);
    } else if (rem >= child.count) {
      leftKids.push(child);
      rem -= child.count;
    } else {
      [midLeft, midRight] = splitTree(child, rem);
      rem = 0;
    }
  }
  // Combine via joinTrees so every branch keeps strictly uniform child depths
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
      return makeLeaf(
        [...left.values, ...right.values],
        hasMeta
          ? [
              ...(left.utf16s ?? new Array<number>(left.count).fill(0)),
              ...(right.utf16s ?? new Array<number>(right.count).fill(0)),
            ]
          : undefined,
        hasMeta
          ? [
              ...(left.bytess ?? new Array<number>(left.count).fill(0)),
              ...(right.bytess ?? new Array<number>(right.count).fill(0)),
            ]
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
  if (dl > dr) {
    const branch = left as HeightBranch;
    const kids = branch.children.slice();
    const merged = joinTrees(kids.at(-1) ?? null, right);
    if (!merged) return splitOverflowBranch(kids);
    if (!merged.isLeaf && merged.depth === dl) {
      kids.splice(kids.length - 1, 1, ...merged.children);
    } else {
      kids[kids.length - 1] = merged;
    }
    return splitOverflowBranch(kids);
  }
  const branch = right as HeightBranch;
  const kids = branch.children.slice();
  const merged = joinTrees(left, kids[0] ?? null);
  if (!merged) return splitOverflowBranch(kids);
  if (!merged.isLeaf && merged.depth === dr) {
    kids.splice(0, 1, ...merged.children);
  } else {
    kids[0] = merged;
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

  getHeight(index: number): number {
    let cur = this.root;
    if (!cur || index < 0 || index >= cur.count) return 0;
    let rem = index;
    while (!cur.isLeaf) {
      const kids: HeightTreeNode[] = cur.children;
      let found = false;
      for (const kid of kids) {
        if (rem < kid.count) {
          cur = kid;
          found = true;
          break;
        }
        rem -= kid.count;
      }
      if (!found) return 0;
    }
    return cur.values[rem] ?? 0;
  }

  setHeight(index: number, height: number): void {
    if (
      !this.root ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= this.root.count
    ) {
      return;
    }
    if (typeof height !== 'number' || !Number.isFinite(height) || height < 0) {
      return;
    }
    const path: HeightBranch[] = [];
    let cur: HeightTreeNode = this.root;
    let rem = index;
    while (!cur.isLeaf) {
      path.push(cur);
      for (const kid of cur.children) {
        if (rem < kid.count) {
          cur = kid;
          break;
        }
        rem -= kid.count;
      }
    }
    const delta = height - cur.values[rem];
    if (Math.abs(delta) < 0.01) return;
    cur.values[rem] = height;
    cur.prefix32 = buildPrefix32(cur.values);
    // Recompute exact sums bottom-up to prevent cumulative IEEE-754 float drift
    let leafSum = 0;
    for (const v of cur.values) {
      leafSum += v;
    }
    cur.height = leafSum;
    for (let i = path.length - 1; i >= 0; i -= 1) {
      let branchSum = 0;
      for (const kid of path[i].children) branchSum += kid.height;
      path[i].height = branchSum;
    }
  }

  offsetOf(index: number): number {
    let cur = this.root;
    if (!cur || !Number.isFinite(index) || index <= 0) return 0;
    const clamped = Math.floor(index);
    if (clamped >= cur.count) return cur.height;
    let rem = clamped;
    let sum = 0;
    while (!cur.isLeaf) {
      const kids: HeightTreeNode[] = cur.children;
      for (const kid of kids) {
        if (rem < kid.count) {
          cur = kid;
          break;
        }
        rem -= kid.count;
        sum += kid.height;
      }
    }
    if (cur.prefix32) {
      return sum + cur.prefix32[rem] / QUANT_SCALE;
    }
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
      let descended = false;
      for (let i = 0; i < kids.length; i += 1) {
        if (remY < kids[i].height || i === kids.length - 1) {
          cur = kids[i];
          descended = true;
          break;
        }
        remY -= kids[i].height;
        idx += kids[i].count;
      }
      if (!descended) return Math.max(0, this.length - 1);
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

/** Viewport scroll anchor capturing an element's top offset and device pixel ratio. */
export interface ScrollAnchor {
  readonly dpr: number;
  readonly element: HTMLElement;
  readonly viewportTop: number;
}

/** Captures the first visible element relative to the scroll viewport before layout writes. */
export function getScrollAnchor(
  scrollEl: HTMLElement | null,
  editable: HTMLElement,
  excludeEls?: ReadonlySet<Element>,
  minBlockIndex = 0
): ScrollAnchor | null {
  if (!scrollEl || scrollEl.scrollTop <= 0) return null;
  const scrollBox = scrollEl.getBoundingClientRect?.();
  if (!scrollBox || scrollBox.height <= 0) return null;
  const dpr = scrollEl.ownerDocument.defaultView?.devicePixelRatio || 1;
  let bestEl: HTMLElement | null = null;
  let bestOrder = Number.POSITIVE_INFINITY;
  let bestTop = 0;
  for (const child of editable.children) {
    const el = child as HTMLElement;
    if (
      el.style.display === 'none' ||
      el.getAttribute('data-virtual-spacer') === 'true' ||
      excludeEls?.has(el)
    ) {
      continue;
    }
    const rect = el.getBoundingClientRect?.();
    if (!rect || rect.height <= 0) continue;
    if (rect.bottom > scrollBox.top + 1) {
      const inner =
        el.getAttribute('data-virtual-slot') === 'true' &&
        el.getAttribute('data-editor-node') !== 'element' &&
        !el.hasAttribute('data-widget-key')
          ? (el.firstElementChild as { __edBlockIdx?: number } | null)
          : (el as { __edBlockIdx?: number });
      const blockIdx =
        typeof inner?.__edBlockIdx === 'number'
          ? inner.__edBlockIdx
          : undefined;
      if (blockIdx !== undefined && blockIdx < minBlockIndex) continue;
      const order = blockIdx !== undefined ? blockIdx : rect.top;
      if (order < bestOrder) {
        bestOrder = order;
        bestEl = el;
        bestTop = rect.top;
      }
    }
  }
  return bestEl ? { dpr, element: bestEl, viewportTop: bestTop } : null;
}

/** Restores the anchored element's exact viewport offset with device-pixel rounding. */
export function scrollFix(
  scrollEl: HTMLElement | null,
  anchor: ScrollAnchor | null
): void {
  if (
    !scrollEl ||
    !anchor ||
    !anchor.element.isConnected ||
    anchor.element.style.display === 'none'
  ) {
    return;
  }
  const rect = anchor.element.getBoundingClientRect?.();
  if (!rect || (rect.height <= 0 && rect.top === 0)) return;
  const rawDelta = rect.top - anchor.viewportTop;
  const snapped = Math.round(rawDelta * anchor.dpr) / anchor.dpr;
  if (Math.abs(snapped) < 0.5 / anchor.dpr) return;
  if (typeof scrollEl.scrollBy === 'function') {
    scrollEl.scrollBy({ behavior: 'instant' as ScrollBehavior, top: snapped });
  } else {
    scrollEl.scrollTop += snapped;
  }
}

/** Estimates a block node's rendered pixel height from its text and line breaks. */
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
