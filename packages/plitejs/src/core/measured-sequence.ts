import {
  countAllocatedNodes,
  countCopiedSlots,
  countWalkedSlots,
} from './work';

/** An item whose `length` the sequence sums, such as a node's token length. */
export type Measured = { readonly length: number };

const WIDTH = 64;
const CAPACITY = 32 ** 5;
const MERGE_BELOW = WIDTH / 4;

type Leaf<T> = Readonly<{
  ends: readonly number[];
  items: readonly T[];
}>;

type Branch<T> = Readonly<{
  children: ReadonlyArray<SequenceNode<T>>;
  counts: readonly number[];
  ends: readonly number[];
}>;

type SequenceNode<T> = Branch<T> | Leaf<T>;

const isBranch = <T>(node: SequenceNode<T>): node is Branch<T> =>
  'children' in node;

const measureOf = <T>(node: SequenceNode<T>): number => node.ends.at(-1) ?? 0;

const countOf = <T>(node: SequenceNode<T>): number =>
  isBranch(node) ? (node.counts.at(-1) ?? 0) : node.ends.length;

const firstAboveOrLast = (bounds: readonly number[], value: number) => {
  let low = 0;
  let high = bounds.length - 1;

  while (low < high) {
    const middle = (low + high) >>> 1;

    if (bounds[middle] > value) high = middle;
    else low = middle + 1;
  }

  return low;
};

const leaf = <T extends Measured>(items: readonly T[]): Leaf<T> => {
  const len = items.length;
  const ends = new Array<number>(len);
  let total = 0;

  for (let i = 0; i < len; i += 1) {
    total += items[i].length;
    ends[i] = total;
  }
  countAllocatedNodes(1);
  countCopiedSlots(2 * len);

  return { ends, items };
};

const branch = <T>(children: ReadonlyArray<SequenceNode<T>>): Branch<T> => {
  const len = children.length;
  const counts = new Array<number>(len);
  const ends = new Array<number>(len);
  let count = 0;
  let total = 0;

  for (let i = 0; i < len; i += 1) {
    const child = children[i];

    count += countOf(child);
    total += measureOf(child);
    counts[i] = count;
    ends[i] = total;
  }
  countAllocatedNodes(1);
  countCopiedSlots(3 * len);

  return { children, counts, ends };
};

const copied = <V>(slots: readonly V[]): V[] => {
  countCopiedSlots(slots.length);

  return slots.slice();
};

const runs = <V>(values: readonly V[]): V[][] => {
  if (values.length <= WIDTH) return [values.slice()];
  const count = Math.ceil(values.length / WIDTH);
  const result = new Array<V[]>(count);
  let from = 0;

  for (let run = 1; run <= count; run += 1) {
    const to = Math.round((run * values.length) / count);

    result[run - 1] = values.slice(from, to);
    from = to;
  }

  return result;
};

const leavesOf = <T extends Measured>(items: readonly T[]): Array<Leaf<T>> =>
  items.length <= WIDTH ? [leaf(items)] : runs(items).map(leaf);

const branchesOf = <T>(
  children: ReadonlyArray<SequenceNode<T>>
): Array<Branch<T>> =>
  children.length <= WIDTH ? [branch(children)] : runs(children).map(branch);

const mergeSmall = <T extends Measured>(
  nodes: Array<SequenceNode<T>>,
  from: number,
  to: number
) => {
  let index = Math.max(0, from);
  let end = Math.min(nodes.length, to);

  while (index < end && nodes.length > 1) {
    if (nodes[index].ends.length >= MERGE_BELOW) {
      index += 1;
      continue;
    }
    const leftIdx = index + 1 < nodes.length ? index : index - 1;
    const left = nodes[leftIdx];
    const right = nodes[leftIdx + 1];
    const merged: Array<SequenceNode<T>> = isBranch(left)
      ? branchesOf([...left.children, ...(right as Branch<T>).children])
      : leavesOf([...left.items, ...(right as Leaf<T>).items]);

    nodes.splice(leftIdx, 2, ...merged);
    end += merged.length - 2;
    index = leftIdx + merged.length;
  }
};

const pushAll = <T>(target: T[], source: readonly T[]) => {
  for (const item of source) target.push(item);
};

const spliceNode = <T extends Measured>(
  node: SequenceNode<T>,
  index: number,
  deleteCount: number,
  inserted: readonly T[]
): Array<SequenceNode<T>> => {
  if (!isBranch(node)) {
    const next = node.items
      .slice(0, index)
      .concat(inserted, node.items.slice(index + deleteCount));

    return next.length === 0 ? [] : leavesOf(next);
  }
  const firstChild =
    index >= countOf(node)
      ? node.children.length - 1
      : firstAboveOrLast(node.counts, index);
  const endOffset = index + deleteCount;
  const lastChild =
    deleteCount === 0
      ? firstChild
      : firstAboveOrLast(node.counts, endOffset - 1);
  const firstStart = firstChild === 0 ? 0 : node.counts[firstChild - 1];
  const out = node.children.slice(0, firstChild);

  if (firstChild === lastChild) {
    pushAll(
      out,
      spliceNode(
        node.children[firstChild],
        index - firstStart,
        deleteCount,
        inserted
      )
    );
  } else {
    const lastStart = node.counts[lastChild - 1];

    pushAll(
      out,
      spliceNode(
        node.children[firstChild],
        index - firstStart,
        node.counts[firstChild] - index,
        inserted
      )
    );
    pushAll(
      out,
      spliceNode(node.children[lastChild], 0, endOffset - lastStart, [])
    );
  }

  const tailStart = out.length;

  for (let i = lastChild + 1; i < node.children.length; i += 1) {
    out.push(node.children[i]);
  }
  if (out.length > 1) mergeSmall(out, firstChild - 1, tailStart + 1);

  return out.length === 0 ? [] : branchesOf(out);
};

/** `[from, to)` in one list and `[from, to)` in another that hold different items. */
export type ChangedRange = [number, number, number, number];

const itemsOf = <T>(node: SequenceNode<T>, into: T[]) => {
  if (!isBranch(node)) {
    for (const item of node.items) into.push(item);

    return into;
  }
  for (const child of node.children) itemsOf(child, into);

  return into;
};

const childrenOf = <T>(nodes: ReadonlyArray<SequenceNode<T>>) =>
  nodes.flatMap((node) => (isBranch(node) ? node.children : []));

const differ = <T>(same: (left: T, right: T) => boolean) => {
  const ranges: ChangedRange[] = [];
  const push = (fromA: number, toA: number, fromB: number, toB: number) => {
    if (fromA === toA && fromB === toB) return;
    const last = ranges.at(-1);

    if (last && last[1] === fromA && last[3] === fromB) {
      last[1] = toA;
      last[3] = toB;
    } else {
      ranges.push([fromA, toA, fromB, toB]);
    }
  };
  const flat = (
    left: readonly T[],
    right: readonly T[],
    atA: number,
    atB: number
  ) => {
    let head = 0;

    while (
      head < left.length &&
      head < right.length &&
      same(left[head], right[head])
    ) {
      head += 1;
    }
    let tail = 0;

    while (
      tail < left.length - head &&
      tail < right.length - head &&
      same(left[left.length - 1 - tail], right[right.length - 1 - tail])
    ) {
      tail += 1;
    }
    push(
      atA + head,
      atA + left.length - tail,
      atB + head,
      atB + right.length - tail
    );
  };
  const startsOf = (nodes: ReadonlyArray<SequenceNode<T>>, at: number) => {
    const starts = new Array<number>(nodes.length + 1);

    starts[0] = at;
    for (let i = 0; i < nodes.length; i += 1) {
      starts[i + 1] = starts[i] + countOf(nodes[i]);
    }

    return starts;
  };
  const siblings = (
    left: ReadonlyArray<SequenceNode<T>>,
    right: ReadonlyArray<SequenceNode<T>>,
    atA: number,
    atB: number
  ) => {
    const startsA = startsOf(left, atA);
    const startsB = startsOf(right, atB);
    const positions = new Map<SequenceNode<T>, number>();

    for (let i = 0; i < right.length; i += 1) positions.set(right[i], i);

    let fromA = 0;
    let fromB = 0;
    const gap = (toA: number, toB: number) => {
      if (toA - fromA === toB - fromB) {
        for (let offset = 0; offset < toA - fromA; offset += 1) {
          node(
            left[fromA + offset],
            right[fromB + offset],
            startsA[fromA + offset],
            startsB[fromB + offset]
          );
        }

        return;
      }

      const lefts = left.slice(fromA, toA);
      const rights = right.slice(fromB, toB);

      if (lefts.length > 0 && rights.length > 0 && isBranch(lefts[0])) {
        siblings(
          childrenOf(lefts),
          childrenOf(rights),
          startsA[fromA],
          startsB[fromB]
        );

        return;
      }
      flat(
        lefts.flatMap((child) => itemsOf(child, [])),
        rights.flatMap((child) => itemsOf(child, [])),
        startsA[fromA],
        startsB[fromB]
      );
    };

    for (let child = 0; child < left.length; child += 1) {
      const match = positions.get(left[child]);

      if (match === undefined || match < fromB) continue;
      gap(child, match);
      fromA = child + 1;
      fromB = match + 1;
    }
    gap(left.length, right.length);
  };
  const node = (
    left: SequenceNode<T>,
    right: SequenceNode<T>,
    atA: number,
    atB: number
  ) => {
    if (left === right) return;
    if (!isBranch(left) || !isBranch(right)) {
      flat(itemsOf(left, []), itemsOf(right, []), atA, atB);

      return;
    }
    siblings(left.children, right.children, atA, atB);
  };

  return { flat, node, ranges, siblings };
};

const refuseOver = (size: number) => {
  if (size > CAPACITY) {
    throw new RangeError(
      `A sibling list holds at most ${CAPACITY} nodes; this one would hold ${size}.`
    );
  }
};

const wrapRoot = <T extends Measured>(
  nodes: Array<SequenceNode<T>>,
  height: number
): Readonly<{ height: number; root: SequenceNode<T> }> => {
  if (nodes.length === 0) return { height: 1, root: leaf<T>([]) };
  let level = nodes;
  let nextHeight = height;

  while (level.length > 1) {
    level = branchesOf(level);
    nextHeight += 1;
  }
  let root = level[0];

  while (nextHeight > 1 && isBranch(root) && root.children.length === 1) {
    root = root.children[0];
    nextHeight -= 1;
  }
  if (nextHeight === 2 && isBranch(root) && countOf(root) <= WIDTH) {
    return { height: 1, root: leaf(itemsOf(root, [])) };
  }

  return { height: nextHeight, root };
};

/**
 * A persistent list of measured items.
 *
 * @internal
 */
export class MeasuredSequence<T extends Measured> {
  readonly totalLength: number;
  readonly size: number;

  private readonly height: number;
  private readonly root: SequenceNode<T>;

  private constructor(root: SequenceNode<T>, height: number) {
    this.height = height;
    this.totalLength = measureOf(root);
    this.root = root;
    this.size = countOf(root);
  }

  static from<T extends Measured>(items: readonly T[]) {
    refuseOver(items.length);
    const { height, root } = wrapRoot(
      items.length === 0
        ? []
        : leavesOf(items.length <= WIDTH ? items.slice() : items),
      1
    );

    return new MeasuredSequence(root, height);
  }

  at(index: number): T | undefined {
    return this.atWithStart(index)?.item;
  }

  atWithStart(index: number): Readonly<{ item: T; start: number }> | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.size) {
      return null;
    }
    let node = this.root;
    let local = index;
    let start = 0;

    while (isBranch(node)) {
      const child = firstAboveOrLast(node.counts, local);

      if (child > 0) {
        local -= node.counts[child - 1];
        start += node.ends[child - 1];
      }
      node = node.children[child];
    }
    if (local > 0) start += node.ends[local - 1];

    return { item: node.items[local], start };
  }

  startOf(index: number) {
    return index >= this.size
      ? this.totalLength
      : (this.atWithStart(index)?.start ?? 0);
  }

  /** The last item that starts at or before `offset`, or -1 for none. */
  locate(offset: number) {
    return this.locateWithStart(offset)?.index ?? -1;
  }

  locateWithStart(
    offset: number
  ): Readonly<{ index: number; item: T; start: number }> | null {
    if (offset < 0 || this.size === 0) return null;
    let node = this.root;
    let local = offset;
    let index = 0;
    let start = 0;

    while (isBranch(node)) {
      const child = firstAboveOrLast(node.ends, local);

      if (child > 0) {
        const prevEnd = node.ends[child - 1];

        local -= prevEnd;
        start += prevEnd;
        index += node.counts[child - 1];
      }
      node = node.children[child];
    }

    const leafIndex = firstAboveOrLast(node.ends, local);

    if (leafIndex > 0) start += node.ends[leafIndex - 1];

    return { index: index + leafIndex, item: node.items[leafIndex], start };
  }

  set(index: number, item: T): MeasuredSequence<T> {
    return this.replaceEntries([[index, item]]);
  }

  setAll(updated: ReadonlyMap<number, T>): MeasuredSequence<T> {
    return updated.size === 0
      ? this
      : this.replaceEntries([...updated].sort((a, b) => a[0] - b[0]));
  }

  private replaceEntries(
    entries: ReadonlyArray<[number, T]>
  ): MeasuredSequence<T> {
    for (const [index] of entries) {
      if (!Number.isInteger(index) || index < 0 || index >= this.size) {
        throw new RangeError(`Invalid sequence index ${index}.`);
      }
    }
    const updateEnds = <E>(
      prev: readonly number[],
      from: number,
      items: readonly E[],
      measure: (item: E) => number
    ) => {
      const ends = copied(prev);
      let total = from === 0 ? 0 : ends[from - 1];

      for (let i = from; i < items.length; i += 1) {
        total += measure(items[i]);
        ends[i] = total;
      }

      return ends;
    };
    const replaceMany = (
      node: SequenceNode<T>,
      lo: number,
      hi: number,
      base: number
    ): SequenceNode<T> => {
      countAllocatedNodes(1);
      if (!isBranch(node)) {
        const items = copied(node.items);
        let firstChanged = -1;

        for (let k = lo; k < hi; k += 1) {
          const local = entries[k][0] - base;

          if (
            firstChanged === -1 &&
            items[local].length !== entries[k][1].length
          ) {
            firstChanged = local;
          }
          items[local] = entries[k][1];
        }

        return {
          ends:
            firstChanged === -1
              ? node.ends
              : updateEnds(node.ends, firstChanged, items, (it) => it.length),
          items,
        };
      }

      const children = copied(node.children);
      let firstChanged = -1;
      let k = lo;

      while (k < hi) {
        const child = firstAboveOrLast(node.counts, entries[k][0] - base);
        const childStart = child === 0 ? 0 : node.counts[child - 1];
        const childAbsEnd = base + node.counts[child];
        let kEnd = k + 1;

        while (kEnd < hi && entries[kEnd][0] < childAbsEnd) kEnd += 1;
        const before = children[child];
        const after = replaceMany(before, k, kEnd, base + childStart);

        children[child] = after;
        if (firstChanged === -1 && measureOf(after) !== measureOf(before)) {
          firstChanged = child;
        }
        k = kEnd;
      }

      return {
        children,
        counts: node.counts,
        ends:
          firstChanged === -1
            ? node.ends
            : updateEnds(node.ends, firstChanged, children, measureOf),
      };
    };

    return new MeasuredSequence(
      replaceMany(this.root, 0, entries.length, 0),
      this.height
    );
  }

  /**
   * Where this list and `other` hold different items, in order. Subtrees the
   * two share are skipped, so two versions of one list cost the paths to
   * their changes; lists that share nothing compare every item.
   */
  changedRanges(
    other: MeasuredSequence<T>,
    same: (left: T, right: T) => boolean = Object.is
  ): readonly ChangedRange[] {
    const diff = differ(same);

    if (this.height === other.height) {
      diff.node(this.root, other.root, 0, 0);
    } else if (this.height === other.height + 1 && isBranch(this.root)) {
      diff.siblings(this.root.children, [other.root], 0, 0);
    } else if (other.height === this.height + 1 && isBranch(other.root)) {
      diff.siblings([this.root], other.root.children, 0, 0);
    } else {
      diff.flat(this.toArray(), other.toArray(), 0, 0);
    }

    return diff.ranges;
  }

  splice(
    index: number,
    deleteCount: number,
    inserted: readonly T[]
  ): MeasuredSequence<T> {
    if (
      !Number.isInteger(index) ||
      !Number.isInteger(deleteCount) ||
      index < 0 ||
      deleteCount < 0 ||
      index + deleteCount > this.size
    ) {
      throw new RangeError(
        `Invalid sequence splice of ${deleteCount} at ${index}.`
      );
    }
    refuseOver(this.size - deleteCount + inserted.length);
    const wrapped = wrapRoot(
      spliceNode(this.root, index, deleteCount, inserted),
      this.height
    );

    return new MeasuredSequence(wrapped.root, wrapped.height);
  }

  /**
   * Visit the items from `from` on, in order, with each one's index and start,
   * until `visit` returns false.
   */
  forEach(
    from: number,
    visit: (item: T, index: number, start: number) => boolean | void
  ) {
    if (from < 0 || from >= this.size) return;
    let index = from;
    const walk = (
      node: SequenceNode<T>,
      skip: number,
      baseStart: number
    ): boolean => {
      if (!isBranch(node)) {
        let pos = skip === 0 ? baseStart : baseStart + node.ends[skip - 1];

        for (let local = skip; local < node.items.length; local += 1) {
          const item = node.items[local];

          countWalkedSlots(1);
          if (visit(item, index, pos) === false) return false;
          index += 1;
          pos += item.length;
        }

        return true;
      }
      let child = firstAboveOrLast(node.counts, skip);
      let local = child === 0 ? skip : skip - node.counts[child - 1];
      let childStart =
        child === 0 ? baseStart : baseStart + node.ends[child - 1];

      for (; child < node.children.length; child += 1) {
        if (!walk(node.children[child], local, childStart)) return false;
        local = 0;
        childStart = baseStart + node.ends[child];
      }

      return true;
    };

    walk(this.root, from, 0);
  }

  map<U>(transform: (item: T) => U) {
    const items = itemsOf(this.root, []);

    countCopiedSlots(items.length);

    return items.map(transform);
  }

  slice(from = 0, to = this.size) {
    const items: T[] = [];

    if (from < to) {
      this.forEach(from, (item, index) => {
        items.push(item);

        return index + 1 < to;
      });
    }
    countCopiedSlots(items.length);

    return items;
  }

  toArray() {
    const items = itemsOf(this.root, []);

    countCopiedSlots(items.length);

    return items;
  }
}
