import type { Descendant, Path } from '../types';
import { isElementNode } from '../types';
import {
  type CountOrderTree,
  EMPTY_ARR,
  isOrderLeaf,
  type OrderBranch,
  type OrderLeaf,
  type OrderNode,
} from './count-tree';

type LinMaps = readonly [
  WeakMap<object, OrderLeaf<any, any>>,
  WeakMap<object, readonly [OrderBranch<any, any>, number]>,
  WeakMap<object, readonly [object, Path]>,
];

const idxDesc = (
  m: LinMaps,
  top: object,
  list: readonly Descendant[],
  pre: Path
): void => {
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i];
    const p = pre.length ? [...pre, i] : [i];
    m[0].delete(ch);
    m[2].set(ch, [top, p]);
    if (isElementNode(ch) && ch.children.length) {
      idxDesc(m, top, ch.children, p);
    }
  }
};

const idxLeaf = <T, S>(m: LinMaps, leaf: OrderLeaf<T, S>, only?: T): void => {
  for (const it of leaf.items) {
    if (it && typeof it === 'object') {
      m[0].set(it, leaf);
      if (only === undefined && isElementNode(it) && it.children.length) {
        idxDesc(m, it, it.children, EMPTY_ARR);
      }
    }
  }
  if (only !== undefined && isElementNode(only) && only.children.length) {
    idxDesc(m, only, only.children, EMPTY_ARR);
  }
};

const idxBranch = <T, S>(m: LinMaps, b: OrderBranch<T, S>): void => {
  for (let i = 0; i < b.children.length; i += 1) {
    m[1].set(b.children[i], [b, i]);
  }
};

function indexTree<T, S>(n: OrderNode<T, S>, m: LinMaps): void {
  if (isOrderLeaf(n)) {
    idxLeaf(m, n);
    return;
  }
  idxBranch(m, n);
  for (const c of n.children) indexTree(c, m);
}

export const isTreeIndexFresh = (tree: CountOrderTree<any, any>): boolean =>
  tree._lin.o === tree;

export function ensureTreeIndexed(tree: CountOrderTree<any, any>): void {
  const l = tree._lin;
  if (l.o !== tree) {
    const m: LinMaps = (l.m as LinMaps | undefined) ?? [
      new WeakMap(),
      new WeakMap(),
      new WeakMap(),
    ];
    l.m = m;
    l.onLeaf = (leaf, rep) => idxLeaf(m, leaf, rep);
    l.onBranch = (b) => idxBranch(m, b);
    l.onRoot = (r) => indexTree(r, m);
    indexTree(tree.root, m);
    l.o = tree;
  }
}

function locateTop(
  tree: CountOrderTree<any, any>,
  m: LinMaps,
  top: object
): number | null {
  const leaf = m[0].get(top);
  if (!leaf) return null;
  const li = leaf.items.indexOf(top);
  if (li === -1) return null;
  let cur: OrderNode<any, any> = leaf;
  let off = 0;
  while (cur !== tree.root) {
    const e = m[1].get(cur);
    if (!e) return null;
    off += e[0].prefix[e[1]];
    cur = e[0];
  }
  return off + li;
}

export function locateTreeObject(
  tree: CountOrderTree<any, any>,
  target: object
): Path | null {
  const l = tree._lin;
  const m = l.o === tree ? (l.m as LinMaps | undefined) : undefined;
  if (!m) return null;
  const topIdx = locateTop(tree, m, target);
  if (topIdx !== null) return [topIdx];
  const o = m[2].get(target);
  if (!o) return null;
  const ownerIdx = locateTop(tree, m, o[0]);
  return ownerIdx === null ? null : [ownerIdx, ...o[1]];
}
