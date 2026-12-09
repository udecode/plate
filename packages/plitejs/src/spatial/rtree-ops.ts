import { type AABB, aabbArea, aabbContains } from './geometry';
import { sameValueZero } from './rtree-hamt';

export type RTreeEntry<TId> = Readonly<{
  bounds: AABB;
  id: TId;
}>;

export type RTreeLeafNode<TId> = {
  children: Array<RTreeEntry<TId>>;
  height: 1;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  owner: object;
};

export type RTreeBranchNode<TId> = {
  children: Array<RTreeNode<TId>>;
  height: number;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  owner: object;
};

export type RTreeNode<TId> = RTreeBranchNode<TId> | RTreeLeafNode<TId>;

export const createEmptyLeaf = <TId>(owner: object): RTreeLeafNode<TId> => ({
  children: [],
  height: 1,
  maxX: Number.NEGATIVE_INFINITY,
  maxY: Number.NEGATIVE_INFINITY,
  minX: Number.POSITIVE_INFINITY,
  minY: Number.POSITIVE_INFINITY,
  owner,
});

const ensureMutableLeaf = <TId>(
  node: RTreeLeafNode<TId>,
  owner: object
): RTreeLeafNode<TId> =>
  node.owner === owner
    ? node
    : {
        children: node.children.slice(),
        height: 1,
        maxX: node.maxX,
        maxY: node.maxY,
        minX: node.minX,
        minY: node.minY,
        owner,
      };

const ensureMutableBranch = <TId>(
  node: RTreeBranchNode<TId>,
  owner: object
): RTreeBranchNode<TId> =>
  node.owner === owner
    ? node
    : {
        children: node.children.slice(),
        height: node.height,
        maxX: node.maxX,
        maxY: node.maxY,
        minX: node.minX,
        minY: node.minY,
        owner,
      };

const ensureMutableNode = <TId>(
  node: RTreeNode<TId>,
  owner: object
): RTreeNode<TId> =>
  node.height === 1
    ? ensureMutableLeaf(node as RTreeLeafNode<TId>, owner)
    : ensureMutableBranch(node as RTreeBranchNode<TId>, owner);

const calcBBox = <TId>(node: RTreeNode<TId>): void => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  if (node.height === 1) {
    for (const child of (node as RTreeLeafNode<TId>).children) {
      const b = child.bounds;

      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
  } else {
    for (const child of (node as RTreeBranchNode<TId>).children) {
      minX = Math.min(minX, child.minX);
      minY = Math.min(minY, child.minY);
      maxX = Math.max(maxX, child.maxX);
      maxY = Math.max(maxY, child.maxY);
    }
  }

  node.minX = minX;
  node.minY = minY;
  node.maxX = maxX;
  node.maxY = maxY;
};

const extendNodeBBox = <TId>(node: RTreeNode<TId>, bounds: AABB): void => {
  if (bounds.minX < node.minX) node.minX = bounds.minX;
  if (bounds.minY < node.minY) node.minY = bounds.minY;
  if (bounds.maxX > node.maxX) node.maxX = bounds.maxX;
  if (bounds.maxY > node.maxY) node.maxY = bounds.maxY;
};

const enlargedArea = (a: AABB, b: AABB): number =>
  (Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX)) *
  (Math.max(a.maxY, b.maxY) - Math.min(a.minY, b.minY));

const intersectionArea = (a: AABB, b: AABB): number => {
  const minX = Math.max(a.minX, b.minX);
  const minY = Math.max(a.minY, b.minY);
  const maxX = Math.min(a.maxX, b.maxX);
  const maxY = Math.min(a.maxY, b.maxY);

  return Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
};

const bboxMargin = (b: AABB): number => b.maxX - b.minX + (b.maxY - b.minY);

const childBBox = <TId>(child: RTreeNode<TId> | RTreeEntry<TId>): AABB =>
  'bounds' in child ? child.bounds : child;

const distBBox = <TId>(
  children: ReadonlyArray<RTreeNode<TId> | RTreeEntry<TId>>,
  start: number,
  end: number
): AABB => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = start; i < end; i += 1) {
    const b = childBBox(children[i]);

    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }

  return { maxX, maxY, minX, minY };
};

const allDistMargin = <TId>(
  children: Array<RTreeNode<TId> | RTreeEntry<TId>>,
  minEntries: number,
  compare: (
    a: RTreeNode<TId> | RTreeEntry<TId>,
    b: RTreeNode<TId> | RTreeEntry<TId>
  ) => number
): number => {
  children.sort(compare);

  const count = children.length;
  const left = distBBox(children, 0, minEntries);
  const right = distBBox(children, count - minEntries, count);
  let margin = bboxMargin(left) + bboxMargin(right);

  let lMinX = left.minX;
  let lMinY = left.minY;
  let lMaxX = left.maxX;
  let lMaxY = left.maxY;

  for (let i = minEntries; i < count - minEntries; i += 1) {
    const b = childBBox(children[i]);

    if (b.minX < lMinX) lMinX = b.minX;
    if (b.minY < lMinY) lMinY = b.minY;
    if (b.maxX > lMaxX) lMaxX = b.maxX;
    if (b.maxY > lMaxY) lMaxY = b.maxY;
    margin += lMaxX - lMinX + (lMaxY - lMinY);
  }

  let rMinX = right.minX;
  let rMinY = right.minY;
  let rMaxX = right.maxX;
  let rMaxY = right.maxY;

  for (let i = count - minEntries - 1; i >= minEntries; i -= 1) {
    const b = childBBox(children[i]);

    if (b.minX < rMinX) rMinX = b.minX;
    if (b.minY < rMinY) rMinY = b.minY;
    if (b.maxX > rMaxX) rMaxX = b.maxX;
    if (b.maxY > rMaxY) rMaxY = b.maxY;
    margin += rMaxX - rMinX + (rMaxY - rMinY);
  }

  return margin;
};

const compareMinX = <TId>(
  a: RTreeNode<TId> | RTreeEntry<TId>,
  b: RTreeNode<TId> | RTreeEntry<TId>
): number => childBBox(a).minX - childBBox(b).minX;

const compareMinY = <TId>(
  a: RTreeNode<TId> | RTreeEntry<TId>,
  b: RTreeNode<TId> | RTreeEntry<TId>
): number => childBBox(a).minY - childBBox(b).minY;

const chooseSplitIndex = <TId>(
  children: ReadonlyArray<RTreeNode<TId> | RTreeEntry<TId>>,
  minEntries: number
): number => {
  const count = children.length;
  let bestIndex = minEntries;
  let minOverlap = Number.POSITIVE_INFINITY;
  let minArea = Number.POSITIVE_INFINITY;

  for (let i = minEntries; i <= count - minEntries; i += 1) {
    const left = distBBox(children, 0, i);
    const right = distBBox(children, i, count);
    const overlap = intersectionArea(left, right);
    const area = aabbArea(left) + aabbArea(right);

    if (overlap < minOverlap || (overlap === minOverlap && area < minArea)) {
      minOverlap = overlap;
      minArea = area;
      bestIndex = i;
    }
  }

  return bestIndex;
};

const splitNode = <TId>(
  node: RTreeNode<TId>,
  minEntries: number,
  owner: object
): RTreeNode<TId> => {
  const children = node.children as Array<RTreeNode<TId> | RTreeEntry<TId>>;
  const xMargin = allDistMargin(children, minEntries, compareMinX);
  const yMargin = allDistMargin(children, minEntries, compareMinY);

  if (xMargin < yMargin) {
    children.sort(compareMinX);
  }

  const splitIndex = chooseSplitIndex(children, minEntries);
  const rightChildren = children.splice(splitIndex);

  if (node.height === 1) {
    const sibling: RTreeLeafNode<TId> = {
      children: rightChildren as Array<RTreeEntry<TId>>,
      height: 1,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      owner,
    };

    calcBBox(node);
    calcBBox(sibling);

    return sibling;
  }

  const sibling: RTreeBranchNode<TId> = {
    children: rightChildren as Array<RTreeNode<TId>>,
    height: node.height,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    owner,
  };

  calcBBox(node);
  calcBBox(sibling);

  return sibling;
};

const swap = <T>(arr: T[], i: number, j: number): void => {
  const tmp = arr[i];

  arr[i] = arr[j];
  arr[j] = tmp;
};

const quickselect = <T>(
  arr: T[],
  k: number,
  left: number,
  right: number,
  compare: (a: T, b: T) => number
): void => {
  let lo = left;
  let hi = right;

  while (hi > lo) {
    if (hi - lo > 600) {
      const n = hi - lo + 1;
      const m = k - lo + 1;
      const z = Math.log(n);
      const s = 0.5 * Math.exp((2 * z) / 3);
      const sd =
        0.5 * Math.sqrt((z * s * (n - s)) / n) * (m - n / 2 < 0 ? -1 : 1);
      const newLeft = Math.max(lo, Math.floor(k - (m * s) / n + sd));
      const newRight = Math.min(hi, Math.floor(k + ((n - m) * s) / n + sd));

      quickselect(arr, k, newLeft, newRight, compare);
    }

    const pivot = arr[k];
    let i = lo;
    let j = hi;

    swap(arr, lo, k);

    if (compare(arr[hi], pivot) > 0) swap(arr, lo, hi);

    while (i < j) {
      swap(arr, i, j);
      i += 1;
      j -= 1;

      while (compare(arr[i], pivot) < 0) i += 1;
      while (compare(arr[j], pivot) > 0) j -= 1;
    }

    if (compare(arr[lo], pivot) === 0) {
      swap(arr, lo, j);
    } else {
      j += 1;
      swap(arr, j, hi);
    }

    if (j <= k) lo = j + 1;
    if (k <= j) hi = j - 1;
  }
};

const multiSelect = <T>(
  arr: T[],
  left: number,
  right: number,
  sliceSize: number,
  compare: (a: T, b: T) => number
): void => {
  const stack: number[] = [left, right];

  while (stack.length > 0) {
    const hi = stack.pop();
    const lo = stack.pop();

    if (hi === undefined || lo === undefined) break;
    if (hi - lo <= sliceSize) continue;

    const mid = lo + Math.ceil((hi - lo) / sliceSize / 2) * sliceSize;

    quickselect(arr, mid, lo, hi, compare);
    stack.push(lo, mid, mid, hi);
  }
};

const compareEntryMinX = <TId>(
  a: RTreeEntry<TId>,
  b: RTreeEntry<TId>
): number => a.bounds.minX - b.bounds.minX;

const compareEntryMinY = <TId>(
  a: RTreeEntry<TId>,
  b: RTreeEntry<TId>
): number => a.bounds.minY - b.bounds.minY;

export const buildOmt = <TId>(
  items: Array<RTreeEntry<TId>>,
  left: number,
  right: number,
  height: number,
  maxEntries: number,
  owner: object
): RTreeNode<TId> => {
  const count = right - left + 1;
  let branchFactor = maxEntries;
  let currentHeight = height;

  if (count <= branchFactor) {
    const leaf: RTreeLeafNode<TId> = {
      children: items.slice(left, right + 1),
      height: 1,
      maxX: Number.NEGATIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
      minX: Number.POSITIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      owner,
    };

    calcBBox(leaf);

    return leaf;
  }

  if (currentHeight === 0) {
    currentHeight = Math.ceil(Math.log(count) / Math.log(branchFactor));
    branchFactor = Math.ceil(count / branchFactor ** (currentHeight - 1));
  }

  const node: RTreeBranchNode<TId> = {
    children: [],
    height: currentHeight,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    owner,
  };

  const n2 = Math.ceil(count / branchFactor);
  const n1 = n2 * Math.ceil(Math.sqrt(branchFactor));

  multiSelect(items, left, right, n1, compareEntryMinX);

  for (let i = left; i <= right; i += n1) {
    const right2 = Math.min(i + n1 - 1, right);

    multiSelect(items, i, right2, n2, compareEntryMinY);

    for (let j = i; j <= right2; j += n2) {
      const right3 = Math.min(j + n2 - 1, right2);

      node.children.push(
        buildOmt(items, j, right3, currentHeight - 1, maxEntries, owner)
      );
    }
  }

  calcBBox(node);

  return node;
};

export const insertEntry = <TId>(
  root: RTreeNode<TId>,
  entry: RTreeEntry<TId>,
  maxEntries: number,
  minEntries: number,
  owner: object
): RTreeNode<TId> => {
  const path: Array<RTreeNode<TId>> = [];
  let current = ensureMutableNode(root, owner);

  path.push(current);

  while (current.height > 1) {
    const branch = current as RTreeBranchNode<TId>;
    let bestIndex = 0;
    let minEnlargement = Number.POSITIVE_INFINITY;
    let minArea = Number.POSITIVE_INFINITY;

    for (let i = 0; i < branch.children.length; i += 1) {
      const child = branch.children[i];
      const area = aabbArea(child);
      const enlargement = enlargedArea(entry.bounds, child) - area;

      if (
        enlargement < minEnlargement ||
        (enlargement === minEnlargement && area < minArea)
      ) {
        minEnlargement = enlargement;
        minArea = area;
        bestIndex = i;
      }
    }

    const next = ensureMutableNode(branch.children[bestIndex], owner);

    branch.children[bestIndex] = next;
    path.push(next);
    current = next;
  }

  const leaf = current as RTreeLeafNode<TId>;

  leaf.children.push(entry);
  extendNodeBBox(leaf, entry.bounds);

  let level = path.length - 1;

  while (level >= 0) {
    const node = path[level];

    if (node.children.length <= maxEntries) {
      extendNodeBBox(node, entry.bounds);
      level -= 1;
      continue;
    }

    const sibling = splitNode(node, minEntries, owner);

    if (level === 0) {
      const newRoot: RTreeBranchNode<TId> = {
        children: [node, sibling],
        height: node.height + 1,
        maxX: Number.NEGATIVE_INFINITY,
        maxY: Number.NEGATIVE_INFINITY,
        minX: Number.POSITIVE_INFINITY,
        minY: Number.POSITIVE_INFINITY,
        owner,
      };

      calcBBox(newRoot);

      return newRoot;
    }

    const parent = path[level - 1] as RTreeBranchNode<TId>;

    parent.children.push(sibling);
    level -= 1;
  }

  return path[0];
};

export const removeEntry = <TId>(
  root: RTreeNode<TId>,
  id: TId,
  bounds: AABB,
  owner: object
): RTreeNode<TId> => {
  type Frame = { childIndex: number; node: RTreeNode<TId> };

  const stack: Frame[] = [{ childIndex: 0, node: root }];

  while (stack.length > 0) {
    const frame = stack.at(-1);

    if (!frame) break;
    const { node } = frame;

    if (node.height === 1) {
      const leaf = node as RTreeLeafNode<TId>;
      const matchIdx = leaf.children.findIndex((item) =>
        sameValueZero(item.id, id)
      );

      if (matchIdx !== -1) {
        const mutablePath: Array<RTreeNode<TId>> = [];
        const parentChildIdx: number[] = [];

        for (let i = 0; i < stack.length; i += 1) {
          const mutable = ensureMutableNode(stack[i].node, owner);

          mutablePath.push(mutable);

          if (i > 0) {
            const idx = stack[i - 1].childIndex - 1;

            parentChildIdx.push(idx);
            (mutablePath[i - 1] as RTreeBranchNode<TId>).children[idx] =
              mutable;
          }
        }

        const mutableLeaf = mutablePath.at(-1) as RTreeLeafNode<TId>;

        mutableLeaf.children.splice(matchIdx, 1);

        for (let i = mutablePath.length - 1; i >= 0; i -= 1) {
          const cur = mutablePath[i];

          if (cur.children.length === 0) {
            if (i > 0) {
              const parent = mutablePath[i - 1] as RTreeBranchNode<TId>;

              parent.children.splice(parentChildIdx[i - 1], 1);
            } else {
              return createEmptyLeaf(owner);
            }
          } else {
            calcBBox(cur);
          }
        }

        let [nextRoot] = mutablePath;

        while (nextRoot.height > 1 && nextRoot.children.length === 1) {
          [nextRoot] = (nextRoot as RTreeBranchNode<TId>).children;
        }

        return nextRoot;
      }

      stack.pop();
      continue;
    }

    const branch = node as RTreeBranchNode<TId>;

    if (frame.childIndex >= branch.children.length) {
      stack.pop();
      continue;
    }

    const child = branch.children[frame.childIndex];

    frame.childIndex += 1;

    if (aabbContains(child, bounds)) {
      stack.push({ childIndex: 0, node: child });
    }
  }

  return root;
};
