import { countWork } from '../ports';
import type { Descendant, Path } from '../types';
import { isElementNode } from '../types';

const LEAF_TARGET = 64;
export const LEAF_MAX = 128;
const BRANCH_MAX = 32;
export const EMPTY_ARR: readonly never[] =
  /*#__PURE__*/
  Object.freeze([]);
const EMPTY_LEAF: OrderLeaf<any, any> =
  /*#__PURE__*/
  Object.freeze({ height: 0, items: EMPTY_ARR, size: 0 });

export interface OrderLeaf<T, S = number> {
  readonly height: 0;
  readonly items: readonly T[];
  readonly size: number;
  summary?: S;
}

interface OrderBranch<T, S = number> {
  readonly children: ReadonlyArray<OrderNode<T, S>>;
  readonly height: number;
  readonly prefix: Int32Array;
  readonly size: number;
  summary?: S;
}

export type OrderNode<T, S = number> = OrderBranch<T, S> | OrderLeaf<T, S>;

export const isOrderLeaf = <T, S>(n: OrderNode<T, S>): n is OrderLeaf<T, S> =>
  n.height === 0;

const ITEM_LEAF =
  /*#__PURE__*/
  new WeakMap<object, OrderLeaf<any, any>>();
const NODE_PARENT =
  /*#__PURE__*/
  new WeakMap<object, readonly [OrderBranch<any, any>, number]>();
const DESC_OWNER =
  /*#__PURE__*/
  new WeakMap<object, readonly [object, Path]>();

const idxDesc = (top: object, list: readonly Descendant[], pre: Path): void => {
  for (let i = 0; i < list.length; i += 1) {
    const ch = list[i];
    const p = [...pre, i];
    DESC_OWNER.set(ch, [top, p]);
    if (isElementNode(ch) && ch.children.length) idxDesc(top, ch.children, p);
  }
};

const idxCh = (n: unknown): void => {
  if (isElementNode(n) && n.children.length) {
    idxDesc(n, n.children, EMPTY_ARR);
  }
};

const idxLeaf = <T, S>(leaf: OrderLeaf<T, S>, only?: T): void => {
  for (const it of leaf.items) {
    if (it && typeof it === 'object') {
      ITEM_LEAF.set(it, leaf);
      if (only === undefined) idxCh(it);
    }
  }
  if (only !== undefined) idxCh(only);
};

function indexTree<T, S>(n: OrderNode<T, S>): void {
  if (isOrderLeaf(n)) {
    idxLeaf(n);
    return;
  }
  const ch = n.children;
  for (let i = 0; i < ch.length; i += 1) {
    NODE_PARENT.set(ch[i], [n, i]);
    indexTree(ch[i]);
  }
}

const mkLeaf = <T, S>(
  items: readonly T[],
  idx?: boolean,
  rep?: T
): OrderLeaf<T, S> => {
  const l: OrderLeaf<T, S> = { height: 0, items, size: items.length };
  if (idx) idxLeaf(l, rep);
  return l;
};

const mkBranch = <T, S>(
  children: ReadonlyArray<OrderNode<T, S>>,
  height: number,
  idx?: boolean,
  prefixArg?: Int32Array,
  sizeArg = 0
): OrderBranch<T, S> => {
  let prefix = prefixArg;
  let size = sizeArg;
  if (!prefix) {
    prefix = new Int32Array(children.length + 1);
    for (let i = 0; i < children.length; i += 1) {
      size += children[i].size;
      prefix[i + 1] = size;
    }
  }
  const b: OrderBranch<T, S> = { children, height, prefix, size };
  if (idx) {
    for (let i = 0; i < children.length; i += 1) {
      NODE_PARENT.set(children[i], [b, i]);
    }
  }
  return b;
};

function slotOf(prefix: Int32Array, len: number, idx: number): number {
  let [lo, hi] = [0, len - 1];
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (prefix[m + 1] > idx) hi = m;
    else lo = m + 1;
  }
  return lo;
}

const chunk = <T, R>(
  arr: readonly T[],
  step: number,
  fn: (s: readonly T[]) => R
): R[] => {
  const out: R[] = [];
  for (let i = 0; i < arr.length; i += step) {
    out.push(fn(arr.slice(i, i + step)));
  }
  return out;
};

export function buildRoot<T, S>(items: readonly T[]): OrderNode<T, S> {
  if (items.length <= LEAF_MAX) return mkLeaf(items);
  let lv: Array<OrderNode<T, S>> = chunk(items, LEAF_TARGET, (s) => mkLeaf(s));
  for (let h = 1; lv.length > 1; h += 1) {
    lv = chunk(lv, BRANCH_MAX, (s) => mkBranch(s, h));
  }
  return lv[0];
}

const pushAll = <T, S>(n: OrderNode<T, S>, out: T[]): void => {
  if (!n.height) out.push(...(n as OrderLeaf<T, S>).items);
  else for (const k of (n as OrderBranch<T, S>).children) pushAll(k, out);
};

function spliceRec<T, S>(
  n: OrderNode<T, S>,
  idx: number,
  del: number,
  ins: readonly T[],
  idxed: boolean,
  c: { n: number },
  rem?: T[]
): Array<OrderNode<T, S>> {
  if (!n.height) {
    const { items } = n as OrderLeaf<T, S>;
    if (rem && del > 0) rem.push(...items.slice(idx, idx + del));
    const mid = [...items.slice(0, idx), ...ins, ...items.slice(idx + del)];
    c.n += mid.length;
    return !mid.length
      ? []
      : mid.length <= LEAF_MAX
        ? [mkLeaf<T, S>(mid, idxed)]
        : chunk(mid, LEAF_TARGET, (s) => mkLeaf<T, S>(s, idxed));
  }
  const { children: ch, height, prefix: pr } = n as OrderBranch<T, S>;
  const end = idx + del;
  const sCi = idx >= n.size ? ch.length - 1 : slotOf(pr, ch.length, idx);
  let eCi = sCi;
  while (eCi + 1 < ch.length && pr[eCi + 1] < end) eCi += 1;
  const mid: Array<OrderNode<T, S>> = [];
  for (let i = sCi; i <= eCi; i += 1) {
    if (i > sCi && i < eCi) {
      if (rem) pushAll(ch[i], rem);
      continue;
    }
    const cs = pr[i];
    const lo = i === sCi ? idx - cs : 0;
    const hi = i === eCi ? end - cs : pr[i + 1] - cs;
    mid.push(
      ...spliceRec(
        ch[i],
        lo,
        hi - lo,
        i === sCi ? ins : EMPTY_ARR,
        idxed,
        c,
        rem
      )
    );
  }
  const next = [...ch.slice(0, sCi), ...mid, ...ch.slice(eCi + 1)];
  c.n += next.length;
  return next.length
    ? chunk(next, BRANCH_MAX, (s) => mkBranch(s, height, idxed))
    : [];
}

function leavesOf<T, S>(t: CountOrderTree<T, S>) {
  if (!t._lc) {
    const c: Array<readonly T[]> = [];
    const o: number[] = [];
    let acc = 0;
    const go = (n: OrderNode<T, S>) => {
      if (!n.height) {
        if (n.size) {
          o.push(acc);
          c.push((n as OrderLeaf<T, S>).items);
          acc += n.size;
        }
      } else for (const k of (n as OrderBranch<T, S>).children) go(k);
    };
    go(t.root);
    t._lc = c;
    t._oc = o;
  }
  return { chunks: t._lc, offsets: t._oc ?? EMPTY_ARR };
}

function descend<T, S>(
  root: OrderNode<T, S>,
  idx: number,
  pB?: Array<OrderBranch<T, S>>,
  pI?: number[]
): readonly [OrderLeaf<T, S>, number] {
  let cur = root;
  let rem = idx;
  while (!isOrderLeaf(cur)) {
    const ci = slotOf(cur.prefix, cur.children.length, rem);
    if (pB && pI) {
      pB.push(cur);
      pI.push(ci);
    }
    rem -= cur.prefix[ci];
    cur = cur.children[ci];
  }
  return [cur, rem];
}

export interface TreeLineage {
  active: CountOrderTree<any, any> | null;
}

/** Persistent 32-way B+ tree backing ChunkedList. */
export class CountOrderTree<T, S = number> {
  readonly root: OrderNode<T, S>;
  readonly length: number;
  readonly _lin: TreeLineage;
  flatCache?: readonly T[];
  proxyCache?: readonly T[];
  summaryCache?: {
    readonly prefixUtf16: Int32Array;
    readonly total: {
      readonly blocks: number;
      readonly bytes: number;
      readonly utf16: number;
    };
  };
  _idMap?: Map<string, object>;
  _onMutate?: (rem: readonly T[], ins: readonly T[], clear: boolean) => void;
  _lc?: ReadonlyArray<readonly T[]>;
  _oc?: readonly number[];

  constructor(
    root: OrderNode<T, S>,
    lin?: TreeLineage,
    flatCache?: readonly T[]
  ) {
    this.root = root;
    this.length = root.size;
    this._lin = lin ?? { active: null };
    this.flatCache = flatCache;
  }

  get indexed(): boolean {
    return this._lin.active === this;
  }

  protected _spawn(root: OrderNode<T, S>, flat?: readonly T[]): this {
    return new CountOrderTree(root, this._lin, flat) as this;
  }

  private _fork(root: OrderNode<T, S>, ix: boolean, flat?: readonly T[]): this {
    const next = this._spawn(root, flat);
    if (ix) {
      this._lin.active = next;
      next._idMap = this._idMap;
      next._onMutate = this._onMutate;
      this._idMap = undefined;
      this._onMutate = undefined;
    }
    return next;
  }
  get chunks() {
    return leavesOf(this).chunks;
  }
  get offsets() {
    return leavesOf(this).offsets;
  }
  at(i: number): T | undefined {
    const { flatCache: fc, length: len, root } = this;
    if (i < 0 || i >= len) return undefined;
    if (fc !== undefined) return fc[i];
    const [leaf, rem] = descend(root, i);
    return leaf.items[rem];
  }
  set(idx: number, val: T): this {
    const { _lin, _onMutate: om, length: len, root } = this;
    if (idx < 0 || idx >= len) return this;
    const pB: Array<OrderBranch<T, S>> = [];
    const pI: number[] = [];
    const [leaf, rem] = descend(root, idx, pB, pI);
    const prev = leaf.items[rem];
    if (prev === val) return this;
    const ix = _lin.active === this;
    let copied = leaf.items.length;
    const ni = leaf.items.slice();
    ni[rem] = val;
    let ch: OrderNode<T, S> = mkLeaf<T, S>(ni, ix, val);
    for (let d = pB.length - 1; d >= 0; d -= 1) {
      const b = pB[d];
      copied += b.children.length;
      const nc = b.children.slice();
      nc[pI[d]] = ch;
      ch = mkBranch(nc, b.height, ix, b.prefix, b.size);
    }
    countWork('sequence.copy', copied);
    if (ix) om?.([prev], [val], false);
    return this._fork(ch, ix);
  }
  replace(start: number, delC: number, ins: readonly T[]): this {
    const { _lin, _onMutate: om, length: len, root } = this;
    const s = Math.max(0, Math.min(start, len));
    const del = Math.max(0, Math.min(delC, len - s));
    if (!del && !ins.length) return this;
    const ix = _lin.active === this;
    const mut = ix ? om : undefined;
    let nr: OrderNode<T, S>;
    let flat: readonly T[] | undefined;
    if (!(len - del + ins.length)) {
      mut?.(EMPTY_ARR, EMPTY_ARR, true);
      nr = EMPTY_LEAF;
      flat = EMPTY_ARR;
    } else if (!len) {
      nr = buildRoot<T, S>(ins);
      if (ix) indexTree(nr);
      mut?.(EMPTY_ARR, ins, false);
      countWork('sequence.copy', ins.length);
    } else {
      const c = { n: 0 };
      const rem = mut ? ([] as T[]) : undefined;
      let res = spliceRec(root, s, del, ins, ix, c, rem);
      mut?.(rem ?? EMPTY_ARR, ins, false);
      nr = EMPTY_LEAF;
      if (res.length) {
        for (let h = res[0].height + 1; res.length > 1; h += 1) {
          res = chunk(res, BRANCH_MAX, (sl) => mkBranch(sl, h, ix));
        }
        nr = res[0];
        while (!isOrderLeaf(nr) && nr.children.length === 1) {
          nr = nr.children[0];
        }
      }
      countWork('sequence.copy', c.n);
    }
    return this._fork(nr, ix, flat);
  }
  toArray(): readonly T[] {
    const { flatCache: fc, length: len, root } = this;
    if (fc !== undefined) return fc;
    if (isOrderLeaf(root)) return (this.flatCache = root.items);
    countWork('sequence.copy', len);
    const out: T[] = [];
    pushAll(root, out);
    return (this.flatCache = out);
  }
  ensureIndexed(): void {
    if (this._lin.active !== this) {
      indexTree(this.root);
      this._lin.active = this;
    }
  }
  locateObject(target: object): Path | null {
    if (this._lin.active !== this) return null;
    let top = target;
    let rel: Path | null = null;
    let leaf = ITEM_LEAF.get(top);
    if (!leaf) {
      const o = DESC_OWNER.get(target);
      if (!o || !(leaf = ITEM_LEAF.get((top = o[0])))) return null;
      rel = o[1];
    }
    let cur: OrderNode<any, any> = leaf;
    let off = 0;
    while (cur !== this.root) {
      const e = NODE_PARENT.get(cur);
      if (!e) return null;
      off += e[0].prefix[e[1]];
      cur = e[0];
    }
    const li = leaf.items.indexOf(top);
    return li === -1 ? null : rel ? [off + li, ...rel] : [off + li];
  }
}

export const createCountOrderTree = <T>(
  items: readonly T[]
): CountOrderTree<T> =>
  new CountOrderTree(
    items.length ? buildRoot<T, number>(items) : EMPTY_LEAF,
    undefined,
    items.length <= LEAF_MAX ? (items.length ? items : EMPTY_ARR) : undefined
  );
