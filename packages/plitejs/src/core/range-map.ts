import { getDefined } from '../internal/get-defined';
import { type CoreWork, countCoreWork } from './work';

const WIDTH = 32;
const MIN = 16;

type RangeNode<V> = {
  edit: object | null;
  height: number;
  items: Array<RangeNode<V> | V>;
  keys: number[];
  leaf: boolean;
  size: number;
};

export type RangeMap<V> = Readonly<{
  root: RangeNode<V> | null;
  size: number;
}>;

const EMPTY_RANGE_MAP: RangeMap<never> = Object.freeze({
  root: null,
  size: 0,
});

export const emptyRangeMap = <V>(): RangeMap<V> => EMPTY_RANGE_MAP;

type SlotCounter = keyof CoreWork;

const maxKeyOf = <V>(node: RangeNode<V>): number =>
  getDefined(node.keys.at(-1));

const minKeyOf = <V>(node: RangeNode<V>): number => {
  let current = node;

  while (!current.leaf) {
    current = getDefined(current.items[0]) as RangeNode<V>;
  }

  return getDefined(current.keys[0]);
};

const boundIndex = (
  keys: readonly number[],
  target: number,
  upper = false
): number => {
  let lo = 0;
  let hi = keys.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const key = getDefined(keys[mid]);

    if (upper ? key <= target : key < target) lo = mid + 1;
    else hi = mid;
  }

  return lo;
};

const sumBranchSizes = <V>(items: ReadonlyArray<RangeNode<V> | V>): number => {
  let size = 0;

  for (const child of items) size += (child as RangeNode<V>).size;
  return size;
};

const makeLeaf = <V>(
  keys: number[],
  items: V[],
  edit: object | null
): RangeNode<V> => {
  countCoreWork('identityDirectoryNodesCopied');

  return { edit, height: 0, items, keys, leaf: true, size: keys.length };
};

const makeBranch = <V>(
  children: Array<RangeNode<V>>,
  edit: object | null
): RangeNode<V> => {
  const keys = new Array<number>(children.length);
  let size = 0;

  for (let i = 0; i < children.length; i += 1) {
    const child = getDefined(children[i]);

    keys[i] = maxKeyOf(child);
    size += child.size;
  }
  countCoreWork('identityDirectoryNodesCopied');

  return {
    edit,
    height: getDefined(children[0]).height + 1,
    items: children,
    keys,
    leaf: false,
    size,
  };
};

const cloneNode = <V>(
  node: RangeNode<V>,
  edit: object,
  copied?: SlotCounter
): RangeNode<V> => {
  if (node.edit === edit) return node;
  countCoreWork('identityDirectoryNodesCopied');
  if (copied) countCoreWork(copied, node.keys.length);

  return {
    edit,
    height: node.height,
    items: node.items.slice(),
    keys: node.keys.slice(),
    leaf: node.leaf,
    size: node.size,
  };
};

const splitOverflow = <V>(
  owned: RangeNode<V>,
  edit: object
): Readonly<{ first: RangeNode<V>; second: RangeNode<V> | null }> => {
  if (owned.keys.length <= WIDTH) return { first: owned, second: null };

  const totalSize = owned.size;
  const half = owned.keys.length >>> 1;
  const rightKeys = owned.keys.splice(half);
  const rightItems = owned.items.splice(half);
  const leftSize = owned.leaf ? owned.keys.length : sumBranchSizes(owned.items);

  owned.size = leftSize;
  countCoreWork('identityDirectoryNodesCopied');

  return {
    first: owned,
    second: {
      edit,
      height: owned.height,
      items: rightItems,
      keys: rightKeys,
      leaf: owned.leaf,
      size: totalSize - leftSize,
    },
  };
};

const balanceSameHeight = <V>(
  left: RangeNode<V>,
  right: RangeNode<V>,
  edit: object,
  copied?: SlotCounter
): Readonly<{ first: RangeNode<V>; second: RangeNode<V> | null }> => {
  const total = left.keys.length + right.keys.length;

  if (total <= WIDTH) {
    const merged = cloneNode(left, edit, copied);

    merged.keys.push(...right.keys);
    merged.items.push(...right.items);
    merged.size += right.size;
    return { first: merged, second: null };
  }
  if (left.keys.length >= MIN && right.keys.length >= MIN) {
    return { first: left, second: right };
  }

  const allKeys = [...left.keys, ...right.keys];
  const allItems = [...left.items, ...right.items];
  const half = total >>> 1;
  const totalSize = left.size + right.size;
  const nextLeft = cloneNode(left, edit, copied);
  const nextRight = cloneNode(right, edit, copied);

  nextLeft.keys = allKeys.slice(0, half);
  nextLeft.items = allItems.slice(0, half);
  nextLeft.size = nextLeft.leaf ? half : sumBranchSizes(nextLeft.items);
  nextRight.keys = allKeys.slice(half);
  nextRight.items = allItems.slice(half);
  nextRight.size = totalSize - nextLeft.size;
  return { first: nextLeft, second: nextRight };
};

export const rangeMapGet = <V>(
  map: RangeMap<V>,
  key: number
): V | undefined => {
  let node = map.root;

  if (!node) return undefined;

  while (!node.leaf) {
    const idx = boundIndex(node.keys, key);

    if (idx >= node.items.length) return undefined;
    node = getDefined(node.items[idx]) as RangeNode<V>;
  }

  const idx = boundIndex(node.keys, key);

  return idx < node.keys.length && node.keys[idx] === key
    ? (node.items[idx] as V)
    : undefined;
};

type InsertResult<V> = Readonly<{
  added: boolean;
  left: RangeNode<V>;
  right: RangeNode<V> | null;
}>;

const spliceBranchChild = <V>(
  branch: RangeNode<V>,
  slot: number,
  first: RangeNode<V>,
  second: RangeNode<V> | null
) => {
  branch.items[slot] = first;
  branch.keys[slot] = maxKeyOf(first);
  if (second) {
    branch.items.splice(slot + 1, 0, second);
    branch.keys.splice(slot + 1, 0, maxKeyOf(second));
  }
};

const insertInto = <V>(
  node: RangeNode<V>,
  key: number,
  value: V,
  edit: object,
  copied?: SlotCounter
): InsertResult<V> => {
  if (node.leaf) {
    const idx = boundIndex(node.keys, key);

    if (idx < node.keys.length && node.keys[idx] === key) {
      if (node.items[idx] === value) {
        return { added: false, left: node, right: null };
      }
      const owned = cloneNode(node, edit, copied);

      owned.items[idx] = value;
      return { added: false, left: owned, right: null };
    }

    const owned = cloneNode(node, edit, copied);

    owned.keys.splice(idx, 0, key);
    owned.items.splice(idx, 0, value);
    owned.size += 1;
    const split = splitOverflow(owned, edit);

    return { added: true, left: split.first, right: split.second };
  }

  let idx = boundIndex(node.keys, key);

  if (idx >= node.items.length) idx = node.items.length - 1;

  const child = getDefined(node.items[idx]) as RangeNode<V>;
  const res = insertInto(child, key, value, edit, copied);

  if (!res.added && res.left === child && res.right === null) {
    return { added: false, left: node, right: null };
  }

  const owned = cloneNode(node, edit, copied);

  spliceBranchChild(owned, idx, res.left, res.right);
  if (res.added) owned.size += 1;
  const split = splitOverflow(owned, edit);

  return { added: res.added, left: split.first, right: split.second };
};

export const rangeMapSet = <V>(
  map: RangeMap<V>,
  key: number,
  value: V,
  edit: object,
  copied?: SlotCounter
): RangeMap<V> => {
  if (!map.root) {
    return { root: makeLeaf([key], [value], edit), size: 1 };
  }

  const res = insertInto(map.root, key, value, edit, copied);

  if (!res.added && res.left === map.root && res.right === null) return map;

  const nextRoot = res.right
    ? makeBranch([res.left, res.right], edit)
    : res.left;

  return { root: nextRoot, size: nextRoot.size };
};

export const rangeMapDelete = <V>(
  map: RangeMap<V>,
  key: number,
  edit: object,
  copied?: SlotCounter
): RangeMap<V> => rangeMapDeleteRange(map, key, key, edit, copied);

const joinSameOrLower = <V>(
  left: RangeNode<V>,
  right: RangeNode<V>,
  edit: object,
  copied?: SlotCounter
): Readonly<{ first: RangeNode<V>; second: RangeNode<V> | null }> => {
  if (left.height === right.height) {
    return balanceSameHeight(left, right, edit, copied);
  }

  const totalSize = left.size + right.size;
  const descendLeft = left.height > right.height;
  const branch = cloneNode(descendLeft ? left : right, edit, copied);
  const slot = descendLeft ? branch.items.length - 1 : 0;
  const slotChild = getDefined(branch.items[slot]) as RangeNode<V>;
  const sub = descendLeft
    ? joinSameOrLower(slotChild, right, edit, copied)
    : joinSameOrLower(left, slotChild, edit, copied);

  spliceBranchChild(branch, slot, sub.first, sub.second);
  branch.size = totalSize;
  return splitOverflow(branch, edit);
};

const joinNodes = <V>(
  left: RangeNode<V> | null,
  right: RangeNode<V> | null,
  edit: object,
  copied?: SlotCounter
): RangeNode<V> | null => {
  if (!left) return right;
  if (!right) return left;

  const { first, second } = joinSameOrLower(left, right, edit, copied);

  return second ? makeBranch([first, second], edit) : first;
};

const sliceBranch = <V>(
  items: Array<RangeNode<V> | V>,
  edit: object
): RangeNode<V> | null =>
  items.length === 0
    ? null
    : items.length === 1
      ? (getDefined(items[0]) as RangeNode<V>)
      : makeBranch(items as Array<RangeNode<V>>, edit);

const splitRange = <V>(
  node: RangeNode<V> | null,
  bound: number,
  greater: boolean,
  edit: object,
  copied?: SlotCounter
): RangeNode<V> | null => {
  if (!node) return null;
  if (greater ? minKeyOf(node) > bound : maxKeyOf(node) < bound) return node;

  const idx = boundIndex(node.keys, bound, greater);

  if (node.leaf) {
    if (greater ? idx >= node.keys.length : idx === 0) return null;

    return makeLeaf(
      greater ? node.keys.slice(idx) : node.keys.slice(0, idx),
      (greater ? node.items.slice(idx) : node.items.slice(0, idx)) as V[],
      edit
    );
  }

  const sub =
    idx < node.items.length
      ? splitRange(
          getDefined(node.items[idx]) as RangeNode<V>,
          bound,
          greater,
          edit,
          copied
        )
      : null;

  return greater
    ? joinNodes(sub, sliceBranch(node.items.slice(idx + 1), edit), edit, copied)
    : joinNodes(sliceBranch(node.items.slice(0, idx), edit), sub, edit, copied);
};

const rangeMapDeleteRange = <V>(
  map: RangeMap<V>,
  loKey: number,
  hiKey: number,
  edit: object,
  copied?: SlotCounter
): RangeMap<V> => {
  if (!map.root || loKey > hiKey) return map;
  if (maxKeyOf(map.root) < loKey || minKeyOf(map.root) > hiKey) return map;

  const merged = joinNodes(
    splitRange(map.root, loKey, false, edit, copied),
    splitRange(map.root, hiKey, true, edit, copied),
    edit,
    copied
  );

  return merged ? { root: merged, size: merged.size } : emptyRangeMap<V>();
};

/** Delete a list of integer keys, coalescing contiguous runs into O(log N) range drops. */
export const rangeMapDeleteRuns = <V>(
  map: RangeMap<V>,
  keys: number[],
  edit: object,
  copied?: SlotCounter
): RangeMap<V> => {
  if (!map.root || keys.length === 0) return map;

  for (let i = 1; i < keys.length; i += 1) {
    if (getDefined(keys[i]) < getDefined(keys[i - 1])) {
      keys.sort((a, b) => a - b);
      break;
    }
  }

  let current = map;
  let runStart = getDefined(keys[0]);
  let runEnd = runStart;

  for (let i = 1; i < keys.length; i += 1) {
    const key = getDefined(keys[i]);

    if (key === runEnd) continue;
    if (key === runEnd + 1) {
      runEnd = key;
      continue;
    }
    current = rangeMapDeleteRange(current, runStart, runEnd, edit, copied);
    if (!current.root) return current;
    runStart = key;
    runEnd = key;
  }

  return rangeMapDeleteRange(current, runStart, runEnd, edit, copied);
};

/** Linear O(N) bottom-up bulk build from strictly ascending keys and values. */
export const rangeMapFromSorted = <V>(
  values: readonly V[],
  keyAt: (index: number) => number,
  edit: object | null = null
): RangeMap<V> => {
  const total = values.length;

  if (total === 0) return emptyRangeMap<V>();

  const leafCount = Math.ceil(total / WIDTH);
  const leafBase = Math.floor(total / leafCount);
  const leafRem = total % leafCount;
  let level = new Array<RangeNode<V>>(leafCount);
  let cursor = 0;

  for (let i = 0; i < leafCount; i += 1) {
    const len = leafBase + (i < leafRem ? 1 : 0);
    const leafKeys = new Array<number>(len);

    for (let j = 0; j < len; j += 1) leafKeys[j] = keyAt(cursor + j);
    level[i] = makeLeaf(leafKeys, values.slice(cursor, cursor + len), edit);
    cursor += len;
  }

  while (level.length > 1) {
    const branchCount = Math.ceil(level.length / WIDTH);
    const base = Math.floor(level.length / branchCount);
    const rem = level.length % branchCount;
    const nextLevel = new Array<RangeNode<V>>(branchCount);
    let pos = 0;

    for (let i = 0; i < branchCount; i += 1) {
      const len = base + (i < rem ? 1 : 0);

      nextLevel[i] = makeBranch(level.slice(pos, pos + len), edit);
      pos += len;
    }

    level = nextLevel;
  }

  return { root: getDefined(level[0]), size: total };
};

export const rangeMapForEach = <V>(
  map: RangeMap<V>,
  visit: (value: V, key: number) => void
) => {
  const walk = (node: RangeNode<V>) => {
    if (node.leaf) {
      for (let i = 0; i < node.keys.length; i += 1) {
        visit(getDefined(node.items[i]) as V, getDefined(node.keys[i]));
      }
      return;
    }
    for (const child of node.items) walk(child as RangeNode<V>);
  };

  if (map.root) walk(map.root);
};

export const rangeMapNodeCount = (map: RangeMap<unknown>): number => {
  let count = 0;
  const walk = (node: RangeNode<unknown>) => {
    count += 1;
    if (node.leaf) return;
    for (const child of node.items) walk(child as RangeNode<unknown>);
  };

  if (map.root) walk(map.root);
  return count;
};
