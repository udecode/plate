/**
 * Pure, immutable persistent B-tree summary tree (`SumTree`) keyed by
 * strictly ordered UTF-16 string keys (such as fractional index locators).
 *
 * Shared internally by `plitejs/workspace` (`MultiBuffer`) and future
 * viewport/pagination trees without crossing entrypoint DAG boundaries.
 */

export type SumTreeSummaryMonoid<TItem, TSummary> = Readonly<{
  combine: (left: TSummary, right: TSummary) => TSummary;
  empty: TSummary;
  summarize: (item: TItem) => TSummary;
}>;

export type SumTreeEntry<TItem> = Readonly<{
  item: TItem;
  key: string;
}>;

export type SumTreeSeekHit<TItem, TSummary> = Readonly<{
  index: number;
  item: TItem;
  key: string;
  prefixSummary: TSummary;
}>;

const MIN_DEGREE = 4;
const MAX_DEGREE = 8;

type LeafNode<TItem, TSummary> = Readonly<{
  count: number;
  entries: ReadonlyArray<SumTreeEntry<TItem>>;
  height: 0;
  kind: 'leaf';
  maxKey: string;
  summary: TSummary;
}>;

type InternalNode<TItem, TSummary> = Readonly<{
  children: ReadonlyArray<SumTreeNode<TItem, TSummary>>;
  count: number;
  height: number;
  kind: 'internal';
  maxKey: string;
  summary: TSummary;
}>;

type SumTreeNode<TItem, TSummary> =
  | InternalNode<TItem, TSummary>
  | LeafNode<TItem, TSummary>;

const compareKeys = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const lastItemOf = <T>(items: readonly T[]): T => {
  const item = items.at(-1);

  if (item === undefined) {
    throw new RangeError('Expected non-empty SumTree node.');
  }

  return item;
};

const makeLeaf = <TItem, TSummary>(
  entries: ReadonlyArray<SumTreeEntry<TItem>>,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): LeafNode<TItem, TSummary> => {
  let summary = monoid.empty;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];

    summary =
      i === 0
        ? monoid.summarize(entry.item)
        : monoid.combine(summary, monoid.summarize(entry.item));
  }

  return Object.freeze({
    count: entries.length,
    entries: Object.freeze(entries),
    height: 0 as const,
    kind: 'leaf' as const,
    maxKey: lastItemOf(entries).key,
    summary,
  });
};

const makeInternal = <TItem, TSummary>(
  children: ReadonlyArray<SumTreeNode<TItem, TSummary>>,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): InternalNode<TItem, TSummary> => {
  let count = 0;
  let summary = monoid.empty;

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    count += child.count;
    summary = i === 0 ? child.summary : monoid.combine(summary, child.summary);
  }

  return Object.freeze({
    children: Object.freeze(children),
    count,
    height: children[0].height + 1,
    kind: 'internal' as const,
    maxKey: lastItemOf(children).maxKey,
    summary,
  });
};

const splitLeaf = <TItem, TSummary>(
  entries: ReadonlyArray<SumTreeEntry<TItem>>,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): readonly [LeafNode<TItem, TSummary>, LeafNode<TItem, TSummary>] => {
  const mid = Math.floor(entries.length / 2);

  return [
    makeLeaf(entries.slice(0, mid), monoid),
    makeLeaf(entries.slice(mid), monoid),
  ];
};

const splitInternal = <TItem, TSummary>(
  children: ReadonlyArray<SumTreeNode<TItem, TSummary>>,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): readonly [InternalNode<TItem, TSummary>, InternalNode<TItem, TSummary>] => {
  const mid = Math.floor(children.length / 2);

  return [
    makeInternal(children.slice(0, mid), monoid),
    makeInternal(children.slice(mid), monoid),
  ];
};

const insertNode = <TItem, TSummary>(
  node: SumTreeNode<TItem, TSummary>,
  entry: SumTreeEntry<TItem>,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): ReadonlyArray<SumTreeNode<TItem, TSummary>> => {
  if (node.kind === 'leaf') {
    let lo = 0;
    let hi = node.entries.length;

    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const cmp = compareKeys(node.entries[mid].key, entry.key);

      if (cmp === 0) {
        throw new RangeError(`Duplicate SumTree key "${entry.key}".`);
      }
      if (cmp < 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const nextEntries = [
      ...node.entries.slice(0, lo),
      entry,
      ...node.entries.slice(lo),
    ];

    return nextEntries.length > MAX_DEGREE
      ? splitLeaf(nextEntries, monoid)
      : [makeLeaf(nextEntries, monoid)];
  }

  let childIndex = node.children.length - 1;

  for (let i = 0; i < node.children.length; i += 1) {
    if (compareKeys(entry.key, node.children[i].maxKey) <= 0) {
      childIndex = i;
      break;
    }
  }

  const inserted = insertNode(node.children[childIndex], entry, monoid);
  const nextChildren = [
    ...node.children.slice(0, childIndex),
    ...inserted,
    ...node.children.slice(childIndex + 1),
  ];

  return nextChildren.length > MAX_DEGREE
    ? splitInternal(nextChildren, monoid)
    : [makeInternal(nextChildren, monoid)];
};

const updateNode = <TItem, TSummary>(
  node: SumTreeNode<TItem, TSummary>,
  key: string,
  updater: (item: TItem) => TItem,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): SumTreeNode<TItem, TSummary> | null => {
  if (node.kind === 'leaf') {
    let lo = 0;
    let hi = node.entries.length - 1;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const cur = node.entries[mid];
      const cmp = compareKeys(cur.key, key);

      if (cmp === 0) {
        const nextItem = updater(cur.item);

        if (Object.is(nextItem, cur.item)) return node;
        const nextEntries = node.entries.slice();

        nextEntries[mid] = Object.freeze({ item: nextItem, key });

        return makeLeaf(nextEntries, monoid);
      }
      if (cmp < 0) lo = mid + 1;
      else hi = mid - 1;
    }

    return null;
  }

  let childIndex = -1;

  for (let i = 0; i < node.children.length; i += 1) {
    if (compareKeys(key, node.children[i].maxKey) <= 0) {
      childIndex = i;
      break;
    }
  }

  if (childIndex === -1) return null;

  const currentChild = node.children[childIndex];
  const updatedChild = updateNode(currentChild, key, updater, monoid);

  if (updatedChild === null) return null;
  if (updatedChild === currentChild) return node;

  const nextChildren = node.children.slice();

  nextChildren[childIndex] = updatedChild;

  return makeInternal(nextChildren, monoid);
};

const nodeLength = <TItem, TSummary>(
  node: SumTreeNode<TItem, TSummary>
): number =>
  node.kind === 'leaf' ? node.entries.length : node.children.length;

const rebalanceChild = <TItem, TSummary>(
  children: Array<SumTreeNode<TItem, TSummary>>,
  index: number,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): Array<SumTreeNode<TItem, TSummary>> => {
  const target = children[index];

  if (nodeLength(target) >= MIN_DEGREE) return children;

  const leftSibling = index > 0 ? children[index - 1] : null;
  const rightSibling = index + 1 < children.length ? children[index + 1] : null;

  if (target.kind === 'leaf') {
    const leftLeaf = leftSibling as LeafNode<TItem, TSummary> | null;
    const rightLeaf = rightSibling as LeafNode<TItem, TSummary> | null;

    if (leftLeaf && leftLeaf.entries.length > MIN_DEGREE) {
      const borrowed = lastItemOf(leftLeaf.entries);
      const next = children.slice();

      next[index - 1] = makeLeaf(leftLeaf.entries.slice(0, -1), monoid);
      next[index] = makeLeaf([borrowed, ...target.entries], monoid);

      return next;
    }
    if (rightLeaf && rightLeaf.entries.length > MIN_DEGREE) {
      const borrowed = rightLeaf.entries[0];
      const next = children.slice();

      next[index] = makeLeaf([...target.entries, borrowed], monoid);
      next[index + 1] = makeLeaf(rightLeaf.entries.slice(1), monoid);

      return next;
    }
    if (leftLeaf) {
      const merged = makeLeaf([...leftLeaf.entries, ...target.entries], monoid);

      return [
        ...children.slice(0, index - 1),
        merged,
        ...children.slice(index + 1),
      ];
    }
    if (rightLeaf) {
      const merged = makeLeaf(
        [...target.entries, ...rightLeaf.entries],
        monoid
      );

      return [
        ...children.slice(0, index),
        merged,
        ...children.slice(index + 2),
      ];
    }

    return children;
  }

  const leftInternal = leftSibling as InternalNode<TItem, TSummary> | null;
  const rightInternal = rightSibling as InternalNode<TItem, TSummary> | null;

  if (leftInternal && leftInternal.children.length > MIN_DEGREE) {
    const borrowed = lastItemOf(leftInternal.children);
    const next = children.slice();

    next[index - 1] = makeInternal(leftInternal.children.slice(0, -1), monoid);
    next[index] = makeInternal([borrowed, ...target.children], monoid);

    return next;
  }
  if (rightInternal && rightInternal.children.length > MIN_DEGREE) {
    const borrowed = rightInternal.children[0];
    const next = children.slice();

    next[index] = makeInternal([...target.children, borrowed], monoid);
    next[index + 1] = makeInternal(rightInternal.children.slice(1), monoid);

    return next;
  }
  if (leftInternal) {
    const merged = makeInternal(
      [...leftInternal.children, ...target.children],
      monoid
    );

    return [
      ...children.slice(0, index - 1),
      merged,
      ...children.slice(index + 1),
    ];
  }
  if (rightInternal) {
    const merged = makeInternal(
      [...target.children, ...rightInternal.children],
      monoid
    );

    return [...children.slice(0, index), merged, ...children.slice(index + 2)];
  }

  return children;
};

type RemoveResult<TItem, TSummary> = Readonly<{
  node: SumTreeNode<TItem, TSummary> | null;
  removed: boolean;
}>;

const removeNode = <TItem, TSummary>(
  node: SumTreeNode<TItem, TSummary>,
  key: string,
  monoid: SumTreeSummaryMonoid<TItem, TSummary>
): RemoveResult<TItem, TSummary> => {
  if (node.kind === 'leaf') {
    let lo = 0;
    let hi = node.entries.length - 1;

    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const cmp = compareKeys(node.entries[mid].key, key);

      if (cmp === 0) {
        const nextEntries = [
          ...node.entries.slice(0, mid),
          ...node.entries.slice(mid + 1),
        ];

        return {
          node: nextEntries.length === 0 ? null : makeLeaf(nextEntries, monoid),
          removed: true,
        };
      }
      if (cmp < 0) lo = mid + 1;
      else hi = mid - 1;
    }

    return { node, removed: false };
  }

  let childIndex = -1;

  for (let i = 0; i < node.children.length; i += 1) {
    if (compareKeys(key, node.children[i].maxKey) <= 0) {
      childIndex = i;
      break;
    }
  }

  if (childIndex === -1) return { node, removed: false };

  const childResult = removeNode(node.children[childIndex], key, monoid);

  if (!childResult.removed) return { node, removed: false };

  if (childResult.node === null) {
    const remaining = [
      ...node.children.slice(0, childIndex),
      ...node.children.slice(childIndex + 1),
    ];

    if (remaining.length === 0) return { node: null, removed: true };

    return { node: makeInternal(remaining, monoid), removed: true };
  }

  const replaced = node.children.slice();

  replaced[childIndex] = childResult.node;
  const balanced = rebalanceChild(replaced, childIndex, monoid);

  return { node: makeInternal(balanced, monoid), removed: true };
};

export class SumTree<TItem, TSummary> {
  readonly monoid: SumTreeSummaryMonoid<TItem, TSummary>;
  private readonly root: SumTreeNode<TItem, TSummary> | null;

  private constructor(
    monoid: SumTreeSummaryMonoid<TItem, TSummary>,
    root: SumTreeNode<TItem, TSummary> | null
  ) {
    this.monoid = monoid;
    this.root = root;
    Object.freeze(this);
  }

  static empty<TItem, TSummary>(
    monoid: SumTreeSummaryMonoid<TItem, TSummary>
  ): SumTree<TItem, TSummary> {
    return new SumTree(monoid, null);
  }

  static fromEntries<TItem, TSummary>(
    entries: ReadonlyArray<SumTreeEntry<TItem>>,
    monoid: SumTreeSummaryMonoid<TItem, TSummary>
  ): SumTree<TItem, TSummary> {
    let tree = SumTree.empty(monoid);

    for (const entry of entries) {
      tree = tree.insert(entry.key, entry.item);
    }

    return tree;
  }

  get size(): number {
    return this.root ? this.root.count : 0;
  }

  get summary(): TSummary {
    return this.root ? this.root.summary : this.monoid.empty;
  }

  get maxKey(): string | null {
    return this.root ? this.root.maxKey : null;
  }

  getAt(index: number): SumTreeSeekHit<TItem, TSummary> | null {
    if (
      !this.root ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= this.root.count
    ) {
      return null;
    }

    let node: SumTreeNode<TItem, TSummary> = this.root;
    let remaining = index;
    let prefixSummary = this.monoid.empty;
    let hasPrefix = false;

    while (node.kind === 'internal') {
      for (const child of node.children) {
        if (remaining < child.count) {
          node = child;
          break;
        }
        remaining -= child.count;
        prefixSummary = hasPrefix
          ? this.monoid.combine(prefixSummary, child.summary)
          : child.summary;
        hasPrefix = true;
      }
    }

    for (let i = 0; i < remaining; i += 1) {
      const itemSummary = this.monoid.summarize(node.entries[i].item);

      prefixSummary = hasPrefix
        ? this.monoid.combine(prefixSummary, itemSummary)
        : itemSummary;
      hasPrefix = true;
    }

    const entry = node.entries[remaining];

    return {
      index,
      item: entry.item,
      key: entry.key,
      prefixSummary,
    };
  }

  getByKey(key: string): SumTreeSeekHit<TItem, TSummary> | null {
    if (!this.root) return null;

    let node: SumTreeNode<TItem, TSummary> = this.root;
    let index = 0;
    let prefixSummary = this.monoid.empty;
    let hasPrefix = false;

    while (node.kind === 'internal') {
      let descended = false;

      for (const child of node.children) {
        if (compareKeys(key, child.maxKey) <= 0) {
          node = child;
          descended = true;
          break;
        }
        index += child.count;
        prefixSummary = hasPrefix
          ? this.monoid.combine(prefixSummary, child.summary)
          : child.summary;
        hasPrefix = true;
      }

      if (!descended) return null;
    }

    for (const entry of node.entries) {
      const cmp = compareKeys(entry.key, key);

      if (cmp === 0) {
        return {
          index,
          item: entry.item,
          key: entry.key,
          prefixSummary,
        };
      }
      if (cmp > 0) return null;

      index += 1;
      const itemSummary = this.monoid.summarize(entry.item);

      prefixSummary = hasPrefix
        ? this.monoid.combine(prefixSummary, itemSummary)
        : itemSummary;
      hasPrefix = true;
    }

    return null;
  }

  seek(
    predicate: (accumulated: TSummary) => boolean
  ): SumTreeSeekHit<TItem, TSummary> | null {
    if (!this.root || !predicate(this.root.summary)) return null;

    let node: SumTreeNode<TItem, TSummary> = this.root;
    let index = 0;
    let prefixSummary = this.monoid.empty;
    let hasPrefix = false;

    while (node.kind === 'internal') {
      let descended = false;

      for (const child of node.children) {
        const nextAcc = hasPrefix
          ? this.monoid.combine(prefixSummary, child.summary)
          : child.summary;

        if (predicate(nextAcc)) {
          node = child;
          descended = true;
          break;
        }

        index += child.count;
        prefixSummary = nextAcc;
        hasPrefix = true;
      }

      if (!descended) return null;
    }

    for (const entry of node.entries) {
      const itemSummary = this.monoid.summarize(entry.item);
      const nextAcc = hasPrefix
        ? this.monoid.combine(prefixSummary, itemSummary)
        : itemSummary;

      if (predicate(nextAcc)) {
        return {
          index,
          item: entry.item,
          key: entry.key,
          prefixSummary,
        };
      }

      index += 1;
      prefixSummary = nextAcc;
      hasPrefix = true;
    }

    return null;
  }

  insert(key: string, item: TItem): SumTree<TItem, TSummary> {
    const entry: SumTreeEntry<TItem> = Object.freeze({ item, key });

    if (!this.root) {
      return new SumTree(this.monoid, makeLeaf([entry], this.monoid));
    }

    const parts = insertNode(this.root, entry, this.monoid);
    const nextRoot =
      parts.length === 1 ? parts[0] : makeInternal(parts, this.monoid);

    return new SumTree(this.monoid, nextRoot);
  }

  updateByKey(
    key: string,
    updater: (item: TItem) => TItem
  ): SumTree<TItem, TSummary> {
    if (!this.root) return this;

    const updated = updateNode(this.root, key, updater, this.monoid);

    if (updated === null || updated === this.root) return this;

    return new SumTree(this.monoid, updated);
  }

  removeByKey(key: string): SumTree<TItem, TSummary> {
    if (!this.root) return this;

    const result = removeNode(this.root, key, this.monoid);

    if (!result.removed) return this;

    let nextRoot = result.node;

    while (
      nextRoot &&
      nextRoot.kind === 'internal' &&
      nextRoot.children.length === 1
    ) {
      nextRoot = nextRoot.children[0];
    }

    return new SumTree(this.monoid, nextRoot);
  }

  toArray(): ReadonlyArray<SumTreeEntry<TItem>> {
    const out: Array<SumTreeEntry<TItem>> = [];
    const walk = (node: SumTreeNode<TItem, TSummary> | null): void => {
      if (!node) return;
      if (node.kind === 'leaf') {
        for (const entry of node.entries) out.push(entry);

        return;
      }
      for (const child of node.children) walk(child);
    };

    walk(this.root);

    return out;
  }

  /**
   * Verifies structural B-tree invariants and summary monoid homomorphism.
   * Used by formal invariant checks.
   */
  verifyInvariants(equals: (a: TSummary, b: TSummary) => boolean): void {
    if (!this.root) return;

    const verify = (
      node: SumTreeNode<TItem, TSummary>,
      isRoot: boolean,
      prevMaxKey: string | null
    ): string => {
      if (node.kind === 'leaf') {
        if (!isRoot && node.entries.length < MIN_DEGREE) {
          throw new Error(
            `SumTree leaf underflow: ${node.entries.length} < ${MIN_DEGREE}.`
          );
        }
        if (node.entries.length === 0 || node.entries.length > MAX_DEGREE) {
          throw new Error(
            `SumTree leaf occupancy out of bounds: ${node.entries.length}.`
          );
        }
        if (node.count !== node.entries.length) {
          throw new Error('SumTree leaf count mismatch.');
        }
        let cursor = prevMaxKey;
        let expectedSummary = this.monoid.empty;

        for (let i = 0; i < node.entries.length; i += 1) {
          const entry = node.entries[i];

          if (cursor !== null && compareKeys(cursor, entry.key) >= 0) {
            throw new Error(
              `SumTree key order violation: "${cursor}" >= "${entry.key}".`
            );
          }
          cursor = entry.key;
          const itemSummary = this.monoid.summarize(entry.item);

          expectedSummary =
            i === 0
              ? itemSummary
              : this.monoid.combine(expectedSummary, itemSummary);
        }
        if (node.maxKey !== lastItemOf(node.entries).key) {
          throw new Error('SumTree leaf maxKey mismatch.');
        }
        if (!equals(node.summary, expectedSummary)) {
          throw new Error('SumTree leaf summary mismatch.');
        }

        return node.maxKey;
      }

      if (isRoot) {
        if (node.children.length < 2 || node.children.length > MAX_DEGREE) {
          throw new Error(
            `SumTree root internal occupancy out of bounds: ${node.children.length}.`
          );
        }
      } else if (
        node.children.length < MIN_DEGREE ||
        node.children.length > MAX_DEGREE
      ) {
        throw new Error(
          `SumTree internal occupancy out of bounds: ${node.children.length}.`
        );
      }

      let cursor = prevMaxKey;
      let expectedCount = 0;
      let expectedSummary = this.monoid.empty;

      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i];

        if (child.height !== node.height - 1) {
          throw new Error('SumTree height balance violation.');
        }
        cursor = verify(child, false, cursor);
        expectedCount += child.count;
        expectedSummary =
          i === 0
            ? child.summary
            : this.monoid.combine(expectedSummary, child.summary);
      }

      if (node.count !== expectedCount) {
        throw new Error('SumTree internal count mismatch.');
      }
      if (node.maxKey !== lastItemOf(node.children).maxKey) {
        throw new Error('SumTree internal maxKey mismatch.');
      }
      if (!equals(node.summary, expectedSummary)) {
        throw new Error('SumTree internal summary mismatch.');
      }

      return node.maxKey;
    };

    verify(this.root, true, null);
  }
}
