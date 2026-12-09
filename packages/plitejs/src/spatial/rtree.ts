import {
  type AABB,
  type Vec2,
  aabbContains,
  aabbEquals,
  aabbExpand,
  aabbIntersects,
  isFiniteAabb,
  polygonBounds,
  polygonContainsAabb,
  polygonIntersectsAabb,
  segmentIntersectsAabb,
} from './geometry';
import {
  type HamtNode,
  hamtDelete,
  hamtGet,
  hamtSet,
  hashKey,
} from './rtree-hamt';
import {
  buildOmt,
  createEmptyLeaf,
  insertEntry,
  removeEntry,
  type RTreeBranchNode,
  type RTreeLeafNode,
  type RTreeNode,
} from './rtree-ops';

/** Indexed item pairing an identifier with its axis-aligned bounding box. */
export type SpatialEntry<TId = string> = Readonly<{
  bounds: AABB;
  id: TId;
}>;

/** Configuration options for creating a persistent R-tree index. */
export type SpatialTreeOptions = Readonly<{
  maxEntries?: number;
}>;

/** Options for point hit-testing against a spatial tree, including search tolerance and fine filtering. */
export type SpatialPointQueryOptions<TId = string> = Readonly<{
  hitTest?: (id: TId, point: Vec2, bounds: AABB) => boolean;
  tolerance?: number;
}>;

/** Options for line-segment queries against a spatial tree, including search tolerance and fine filtering. */
export type SpatialSegmentQueryOptions<TId = string> = Readonly<{
  hitTest?: (id: TId, from: Vec2, to: Vec2, bounds: AABB) => boolean;
  tolerance?: number;
}>;

/** Options controlling whether rectangular marquee queries match intersecting or fully contained entries. */
export type SpatialMarqueeQueryOptions = Readonly<{
  mode?: 'contain' | 'intersect';
}>;

/** Options for polygon lasso queries, controlling intersection vs containment and optional fine hit-testing. */
export type SpatialLassoQueryOptions<TId = string> = Readonly<{
  hitTest?: (id: TId, polygon: readonly Vec2[], bounds: AABB) => boolean;
  mode?: 'contain' | 'intersect';
}>;

/** Immutable snapshot view of an R-tree supporting viewport, point, segment, marquee, and lasso queries. */
export interface ReadonlySpatialTree<TId = string> {
  readonly size: number;
  bounds(): AABB | null;
  clone(): SpatialTree<TId>;
  entries(): IterableIterator<SpatialEntry<TId>>;
  get(id: TId): AABB | undefined;
  has(id: TId): boolean;
  queryLasso(
    polygon: readonly Vec2[],
    options?: SpatialLassoQueryOptions<TId>
  ): readonly TId[];
  queryMarquee(
    bounds: AABB,
    options?: SpatialMarqueeQueryOptions
  ): readonly TId[];
  queryPoint(
    point: Vec2,
    options?: SpatialPointQueryOptions<TId>
  ): readonly TId[];
  querySegment(
    from: Vec2,
    to: Vec2,
    options?: SpatialSegmentQueryOptions<TId>
  ): readonly TId[];
  queryViewport(bounds: AABB): readonly TId[];
}

/** Mutable persistent R-tree supporting OMT bulk-load, incremental updates, and O(1) immutable snapshots. */
export interface SpatialTree<TId = string> extends ReadonlySpatialTree<TId> {
  clear(): void;
  insert(id: TId, bounds: AABB): void;
  load(entries: Iterable<SpatialEntry<TId>>): void;
  remove(id: TId): boolean;
  snapshot(): ReadonlySpatialTree<TId>;
  update(id: TId, bounds: AABB): boolean;
}

const assertFiniteBounds = (bounds: AABB): void => {
  if (!isFiniteAabb(bounds)) {
    throw new RangeError(
      'SpatialTree bounds must be finite with minX <= maxX and minY <= maxY'
    );
  }
};

const collectAllIds = <TId>(node: RTreeNode<TId>, out: TId[]): void => {
  const stack: Array<RTreeNode<TId>> = [node];

  while (stack.length > 0) {
    const cur = stack.pop();

    if (!cur) break;

    if (cur.height === 1) {
      for (const item of (cur as RTreeLeafNode<TId>).children) {
        out.push(item.id);
      }
    } else {
      const { children } = cur as RTreeBranchNode<TId>;

      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push(children[i]);
      }
    }
  }
};

function* iterateEntries<TId>(
  root: RTreeNode<TId>
): IterableIterator<SpatialEntry<TId>> {
  const stack: Array<RTreeNode<TId>> = [root];

  while (stack.length > 0) {
    const cur = stack.pop();

    if (!cur) break;

    if (cur.height === 1) {
      for (const item of (cur as RTreeLeafNode<TId>).children) {
        yield item;
      }
    } else {
      const { children } = cur as RTreeBranchNode<TId>;

      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push(children[i]);
      }
    }
  }
}

const pointDistanceSqToAabb = (point: Vec2, bounds: AABB): number => {
  const dx = Math.max(bounds.minX - point.x, 0, point.x - bounds.maxX);
  const dy = Math.max(bounds.minY - point.y, 0, point.y - bounds.maxY);

  return dx * dx + dy * dy;
};

class ReadonlySpatialTreeView<TId> implements ReadonlySpatialTree<TId> {
  protected count: number;
  protected idIndex: HamtNode<TId> | null;
  protected readonly maxEntries: number;
  protected readonly minEntries: number;
  protected root: RTreeNode<TId>;

  constructor(
    root: RTreeNode<TId>,
    idIndex: HamtNode<TId> | null,
    count: number,
    maxEntries: number,
    minEntries: number
  ) {
    this.root = root;
    this.idIndex = idIndex;
    this.count = count;
    this.maxEntries = maxEntries;
    this.minEntries = minEntries;
  }

  get size(): number {
    return this.count;
  }

  bounds(): AABB | null {
    if (this.count === 0) return null;

    return {
      maxX: this.root.maxX,
      maxY: this.root.maxY,
      minX: this.root.minX,
      minY: this.root.minY,
    };
  }

  clone(): SpatialTree<TId> {
    return new SpatialTreeImpl<TId>(
      this.root,
      this.idIndex,
      this.count,
      this.maxEntries,
      this.minEntries
    );
  }

  entries(): IterableIterator<SpatialEntry<TId>> {
    return iterateEntries(this.root);
  }

  get(id: TId): AABB | undefined {
    return hamtGet(this.idIndex, id);
  }

  has(id: TId): boolean {
    return hamtGet(this.idIndex, id) !== undefined;
  }

  queryLasso(
    polygon: readonly Vec2[],
    options?: SpatialLassoQueryOptions<TId>
  ): readonly TId[] {
    if (this.count === 0 || polygon.length < 3) return [];

    const polyBox = polygonBounds(polygon);

    if (!polyBox || !aabbIntersects(this.root, polyBox)) return [];

    const contain = options?.mode === 'contain';
    const hitTest = options?.hitTest;
    const out: TId[] = [];
    const stack: Array<RTreeNode<TId>> = [this.root];

    while (stack.length > 0) {
      const cur = stack.pop();

      if (!cur) break;

      if (cur.height === 1) {
        for (const item of (cur as RTreeLeafNode<TId>).children) {
          const matches = contain
            ? aabbContains(polyBox, item.bounds) &&
              polygonContainsAabb(polygon, item.bounds)
            : aabbIntersects(polyBox, item.bounds) &&
              polygonIntersectsAabb(polygon, item.bounds);

          if (matches && (!hitTest || hitTest(item.id, polygon, item.bounds))) {
            out.push(item.id);
          }
        }
      } else {
        const { children } = cur as RTreeBranchNode<TId>;

        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];

          if (aabbIntersects(child, polyBox)) {
            stack.push(child);
          }
        }
      }
    }

    return out;
  }

  queryMarquee(
    bounds: AABB,
    options?: SpatialMarqueeQueryOptions
  ): readonly TId[] {
    if (options?.mode !== 'contain') {
      return this.queryViewport(bounds);
    }
    if (this.count === 0 || !aabbIntersects(this.root, bounds)) return [];

    const out: TId[] = [];
    const stack: Array<RTreeNode<TId>> = [this.root];

    while (stack.length > 0) {
      const cur = stack.pop();

      if (!cur) break;

      if (aabbContains(bounds, cur)) {
        collectAllIds(cur, out);
        continue;
      }

      if (cur.height === 1) {
        for (const item of (cur as RTreeLeafNode<TId>).children) {
          if (aabbContains(bounds, item.bounds)) {
            out.push(item.id);
          }
        }
      } else {
        const { children } = cur as RTreeBranchNode<TId>;

        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];

          if (aabbIntersects(child, bounds)) {
            stack.push(child);
          }
        }
      }
    }

    return out;
  }

  queryPoint(
    point: Vec2,
    options?: SpatialPointQueryOptions<TId>
  ): readonly TId[] {
    if (this.count === 0) return [];

    const tolerance = Math.max(0, options?.tolerance ?? 0);
    const tolSq = tolerance * tolerance;
    const hitTest = options?.hitTest;
    const searchBox: AABB = {
      maxX: point.x + tolerance,
      maxY: point.y + tolerance,
      minX: point.x - tolerance,
      minY: point.y - tolerance,
    };

    if (!aabbIntersects(this.root, searchBox)) return [];

    const out: TId[] = [];
    const stack: Array<RTreeNode<TId>> = [this.root];

    while (stack.length > 0) {
      const cur = stack.pop();

      if (!cur) break;

      if (cur.height === 1) {
        for (const item of (cur as RTreeLeafNode<TId>).children) {
          if (
            pointDistanceSqToAabb(point, item.bounds) <= tolSq &&
            (!hitTest || hitTest(item.id, point, item.bounds))
          ) {
            out.push(item.id);
          }
        }
      } else {
        const { children } = cur as RTreeBranchNode<TId>;

        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];

          if (aabbIntersects(child, searchBox)) {
            stack.push(child);
          }
        }
      }
    }

    return out;
  }

  querySegment(
    from: Vec2,
    to: Vec2,
    options?: SpatialSegmentQueryOptions<TId>
  ): readonly TId[] {
    if (this.count === 0) return [];

    const tolerance = Math.max(0, options?.tolerance ?? 0);
    const hitTest = options?.hitTest;
    const segBox: AABB = {
      maxX: Math.max(from.x, to.x) + tolerance,
      maxY: Math.max(from.y, to.y) + tolerance,
      minX: Math.min(from.x, to.x) - tolerance,
      minY: Math.min(from.y, to.y) - tolerance,
    };

    if (!aabbIntersects(this.root, segBox)) return [];

    const out: TId[] = [];
    const stack: Array<RTreeNode<TId>> = [this.root];

    while (stack.length > 0) {
      const cur = stack.pop();

      if (!cur) break;

      if (cur.height === 1) {
        for (const item of (cur as RTreeLeafNode<TId>).children) {
          const expanded =
            tolerance > 0 ? aabbExpand(item.bounds, tolerance) : item.bounds;

          if (
            segmentIntersectsAabb(from, to, expanded) &&
            (!hitTest || hitTest(item.id, from, to, item.bounds))
          ) {
            out.push(item.id);
          }
        }
      } else {
        const { children } = cur as RTreeBranchNode<TId>;

        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];
          const expanded = tolerance > 0 ? aabbExpand(child, tolerance) : child;

          if (
            aabbIntersects(child, segBox) &&
            segmentIntersectsAabb(from, to, expanded)
          ) {
            stack.push(child);
          }
        }
      }
    }

    return out;
  }

  queryViewport(bounds: AABB): readonly TId[] {
    if (this.count === 0 || !aabbIntersects(this.root, bounds)) return [];

    const out: TId[] = [];
    const stack: Array<RTreeNode<TId>> = [this.root];

    while (stack.length > 0) {
      const cur = stack.pop();

      if (!cur) break;

      if (aabbContains(bounds, cur)) {
        collectAllIds(cur, out);
        continue;
      }

      if (cur.height === 1) {
        for (const item of (cur as RTreeLeafNode<TId>).children) {
          if (aabbIntersects(item.bounds, bounds)) {
            out.push(item.id);
          }
        }
      } else {
        const { children } = cur as RTreeBranchNode<TId>;

        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];

          if (aabbIntersects(child, bounds)) {
            stack.push(child);
          }
        }
      }
    }

    return out;
  }
}

class SpatialTreeImpl<TId>
  extends ReadonlySpatialTreeView<TId>
  implements SpatialTree<TId>
{
  private owner: object;

  constructor(
    root: RTreeNode<TId>,
    idIndex: HamtNode<TId> | null,
    count: number,
    maxEntries: number,
    minEntries: number
  ) {
    super(root, idIndex, count, maxEntries, minEntries);
    this.owner = {};
  }

  clear(): void {
    this.owner = {};
    this.root = createEmptyLeaf(this.owner);
    this.idIndex = null;
    this.count = 0;
  }

  override clone(): SpatialTree<TId> {
    // Rotating owner freezes every existing node in O(1) so neither this tree
    // nor the clone can mutate shared nodes in place.
    this.owner = {};

    return new SpatialTreeImpl<TId>(
      this.root,
      this.idIndex,
      this.count,
      this.maxEntries,
      this.minEntries
    );
  }

  insert(id: TId, bounds: AABB): void {
    this.update(id, bounds);
  }

  load(entries: Iterable<SpatialEntry<TId>>): void {
    const owner = {};
    const dedup = new Map<TId, AABB>();

    for (const entry of entries) {
      assertFiniteBounds(entry.bounds);
      dedup.set(
        entry.id,
        Object.freeze({
          maxX: entry.bounds.maxX,
          maxY: entry.bounds.maxY,
          minX: entry.bounds.minX,
          minY: entry.bounds.minY,
        })
      );
    }

    const items: Array<SpatialEntry<TId>> = [];
    let idIndex: HamtNode<TId> | null = null;

    for (const [id, bounds] of dedup) {
      items.push({ bounds, id });
      idIndex = hamtSet(idIndex, id, bounds, hashKey(id), 0, owner);
    }

    this.owner = owner;
    this.idIndex = idIndex;
    this.count = items.length;
    this.root =
      items.length === 0
        ? createEmptyLeaf(owner)
        : buildOmt(items, 0, items.length - 1, 0, this.maxEntries, owner);
  }

  remove(id: TId): boolean {
    const hash = hashKey(id);
    const prev = hamtGet(this.idIndex, id, hash);

    if (prev === undefined) return false;

    this.root = removeEntry(this.root, id, prev, this.owner);
    this.idIndex = hamtDelete(this.idIndex, id, hash, 0, this.owner);
    this.count -= 1;

    return true;
  }

  snapshot(): ReadonlySpatialTree<TId> {
    this.owner = {};

    return new ReadonlySpatialTreeView<TId>(
      this.root,
      this.idIndex,
      this.count,
      this.maxEntries,
      this.minEntries
    );
  }

  update(id: TId, bounds: AABB): boolean {
    assertFiniteBounds(bounds);

    const frozenBounds: AABB = Object.freeze({
      maxX: bounds.maxX,
      maxY: bounds.maxY,
      minX: bounds.minX,
      minY: bounds.minY,
    });
    const hash = hashKey(id);
    const prev = hamtGet(this.idIndex, id, hash);

    if (prev !== undefined) {
      if (aabbEquals(prev, frozenBounds)) return false;

      this.root = removeEntry(this.root, id, prev, this.owner);
    } else {
      this.count += 1;
    }

    this.root = insertEntry(
      this.root,
      { bounds: frozenBounds, id },
      this.maxEntries,
      this.minEntries,
      this.owner
    );
    this.idIndex = hamtSet(this.idIndex, id, frozenBounds, hash, 0, this.owner);

    return true;
  }
}

/** Create an empty persistent R-tree with optional node fan-out (`maxEntries`, minimum 4, default 9). */
export const createSpatialTree = <TId = string>(
  options?: SpatialTreeOptions
): SpatialTree<TId> => {
  const maxEntries = Math.max(4, Math.floor(options?.maxEntries ?? 9));
  const minEntries = Math.max(2, Math.ceil(maxEntries * 0.4));
  const owner = {};

  return new SpatialTreeImpl<TId>(
    createEmptyLeaf<TId>(owner),
    null,
    0,
    maxEntries,
    minEntries
  );
};
