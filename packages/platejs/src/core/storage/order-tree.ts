import type { OrderCursor, OrderTree } from '../contracts';
import type { Path } from '../types';
import {
  buildRoot,
  CountOrderTree,
  EMPTY_ARR,
  isOrderLeaf,
  LEAF_MAX,
  type OrderNode,
  type TreeLineage,
} from './count-tree';
import {
  ensureTreeIndexed,
  isTreeIndexFresh,
  locateTreeObject,
} from './tree-object-index';

/** Associative monoid describing per-item measurements for an `OrderTree`. */
export interface SummaryMonoid<T, S> {
  readonly add: (a: S, b: S) => S;
  readonly empty: S;
  readonly measure: (item: T) => S;
}

const COUNT_MONOID: SummaryMonoid<unknown, number> =
  /*#__PURE__*/
  Object.freeze({
    add: (a: number, b: number) => a + b,
    empty: 0,
    measure: () => 1,
  });

function sumOf<T, S>(n: OrderNode<T, S>, m: SummaryMonoid<T, S>): S {
  if (n.summary !== undefined) return n.summary;
  let acc = m.empty;
  if (isOrderLeaf(n)) {
    for (const item of n.items) {
      acc = m.add(acc, m.measure(item));
    }
  } else {
    for (const child of n.children) {
      acc = m.add(acc, sumOf(child, m));
    }
  }
  return (n.summary = acc);
}

/** Persistent 32-way B+ order-statistic tree with lazy monoid summaries and cursor seek. */
export class PersistentOrderTree<T, S = number>
  extends CountOrderTree<T, S>
  implements OrderTree<T, S>
{
  readonly monoid: SummaryMonoid<T, S>;

  constructor(
    root: OrderNode<T, S>,
    monoid: SummaryMonoid<T, S>,
    flatCache?: readonly T[],
    lin?: TreeLineage
  ) {
    super(root, flatCache, lin);
    this.monoid = monoid;
  }

  override _c(
    root: OrderNode<T, S>,
    flat?: readonly T[],
    lin?: TreeLineage
  ): this {
    return new PersistentOrderTree(root, this.monoid, flat, lin) as this;
  }

  isIndexFresh(): boolean {
    return isTreeIndexFresh(this);
  }
  ensureIndexed(): void {
    ensureTreeIndexed(this);
  }
  locateObject(target: object): Path | null {
    return locateTreeObject(this, target);
  }

  get summary(): S {
    return this.monoid === (COUNT_MONOID as unknown as SummaryMonoid<T, S>)
      ? (this.length as unknown as S)
      : sumOf(this.root, this.monoid);
  }

  prefix(i: number): S {
    const end = Math.max(0, Math.min(i, this.length));
    const m = this.monoid;
    if (m === (COUNT_MONOID as unknown as SummaryMonoid<T, S>)) {
      return end as unknown as S;
    }
    let acc = m.empty;
    if (!end) return acc;
    if (end === this.length) return this.summary;
    let cur = this.root;
    let rem = end;
    while (!isOrderLeaf(cur)) {
      let k = 0;
      while (k < cur.children.length && cur.prefix[k + 1] <= rem) {
        acc = m.add(acc, sumOf(cur.children[k], m));
        k += 1;
      }
      if (k >= cur.children.length || rem === cur.prefix[k]) return acc;
      rem -= cur.prefix[k];
      cur = cur.children[k];
    }
    for (let k = 0; k < rem; k += 1) acc = m.add(acc, m.measure(cur.items[k]));
    return acc;
  }

  seek(pred: (prefix: S, item: T) => boolean): OrderCursor<T, S> | null {
    if (!this.length) return null;
    const m = this.monoid;
    let acc = m.empty;
    let idx = 0;
    const go = (n: OrderNode<T, S>): OrderCursor<T, S> | null => {
      if (isOrderLeaf(n)) {
        for (const item of n.items) {
          if (pred(acc, item)) return { index: idx, item, prefix: acc };
          acc = m.add(acc, m.measure(item));
          idx += 1;
        }
        return null;
      }
      for (const child of n.children) {
        const h = go(child);
        if (h) return h;
      }
      return null;
    };
    return go(this.root);
  }

  *range(start: number, end: number): Iterable<T> {
    const s = Math.max(0, start);
    const e = Math.min(this.length, end);
    if (s >= e) return;
    if (this.flatCache !== undefined) {
      for (let i = s; i < e; i += 1) yield this.flatCache[i];
      return;
    }
    function* visit(n: OrderNode<T, S>, base: number): Generator<T> {
      if (base + n.size <= s || base >= e) return;
      if (isOrderLeaf(n)) {
        for (
          let i = Math.max(0, s - base), hi = Math.min(n.size, e - base);
          i < hi;
          i += 1
        ) {
          yield n.items[i];
        }
      } else {
        for (let i = 0; i < n.children.length; i += 1) {
          const cb = base + n.prefix[i];
          if (cb >= e) break;
          if (cb + n.children[i].size > s) yield* visit(n.children[i], cb);
        }
      }
    }
    yield* visit(this.root, 0);
  }
  /** Creates a persistent 32-way B+ `OrderTree` from an array and associative monoid. */
  static from<T, S = number>(
    items: readonly T[],
    monoid: SummaryMonoid<T, S> = COUNT_MONOID as unknown as SummaryMonoid<T, S>
  ): PersistentOrderTree<T, S> {
    return !items.length
      ? new PersistentOrderTree(
          { height: 0, items: EMPTY_ARR, size: 0 },
          monoid,
          EMPTY_ARR
        )
      : new PersistentOrderTree(
          buildRoot<T, S>(items),
          monoid,
          items.length <= LEAF_MAX ? items : undefined
        );
  }
}
