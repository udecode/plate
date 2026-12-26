import {
  type ChunkedList,
  chunkedGet,
  chunkedSet,
  chunkedSplice,
  chunkedToArray,
  createChunkedDocValue,
  getDocMainChunks,
  getRootChunks,
  readChunkedRoot,
} from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  createNullProtoRecord,
  getNodeAt,
  getOwn,
  isSafeObjectKey,
  pathEquals,
  sameValue,
} from './clone';
import type { BatchSpliceGroup, BatchSpliceOp } from './contracts';
import {
  failErr as fail,
  failType,
  isFunction,
  isObj,
  isString,
} from './plugin-utils';
import { countWork } from './ports';
import { invertStep, invertSteps } from './step-invert';
import { mapPath, mapPoint, mapSelection } from './step-mapping';
import {
  applyBatchSpliceGroup as applyBatchSpliceGroupImpl,
  applyStepGroup,
} from './storage/batch-splice';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Step,
} from './types';
import { isElementNode, isTextNode } from './types';

export {
  mapPath,
  mapPoint,
  mapSelection,
  type SpliceIntervalOp,
  type TextSpliceOp,
  transformSpliceInterval,
  transformTextSplice,
} from './step-mapping';

/** Callback notified whenever a step replaces `prev` with a cloned node `next`. */
export type NodeReplaceObserver = (prev: object, next: object) => void;

/** Tracker preserving live node keys and liveness across step application. */
export interface NodeLiveTracker {
  readonly hasNodeKey: (node: object) => boolean;
  readonly isLiveNode: (node: object) => boolean;
  readonly markLiveTree: (node: Descendant) => void;
  readonly preserveNodeKey: (prev: object, next: object) => void;
  readonly unmarkLiveTree: (node: Descendant) => void;
  readonly unmarkNode?: (node: object) => void;
}

/** Observer passed to `applyStep` to track replaced and live nodes. */
export type StepNodeObserver = NodeReplaceObserver | NodeLiveTracker;

const { hasOwn, keys: objKeys } = Object;
const nonEmpty = <T extends Record<string, unknown>>(o: T): T | undefined =>
  objKeys(o).length ? o : undefined;
const asTrk = (o?: StepNodeObserver): NodeLiveTracker | undefined =>
  isObj(o) ? (o as NodeLiveTracker) : undefined;
const asRep = (o?: StepNodeObserver) =>
  isFunction(o) ? o : o?.preserveNodeKey;
const cpNull = <T>(src?: Readonly<Record<string, T>>): Record<string, T> =>
  Object.assign(createNullProtoRecord<T>(), src);

const assertIdx = (v: number, min: number, max: number, label: string) => {
  if (!Number.isSafeInteger(v) || v < min || v > max) {
    fail(`Invalid ${label} ${String(v)}`);
  }
};

function assertPath(path: Path, allowEmpty = false): void {
  if (!Array.isArray(path) || (!allowEmpty && !path.length)) {
    fail('Invalid path');
  }
  for (const idx of path) {
    if (!Number.isSafeInteger(idx) || idx < 0) {
      fail(`Invalid path segment ${String(idx)}`);
    }
  }
}

const splitPath = (path: Path): readonly [Path, number] => {
  assertPath(path);
  return [path.slice(0, -1), path.at(-1) ?? 0];
};

function cloneDedup(
  node: Descendant,
  trk: NodeLiveTracker | undefined,
  rep: NodeReplaceObserver | undefined,
  seen: Set<object>
): Descendant {
  countWork('canonicalNodes');
  countWork('allocatedNodes');
  const dup = seen.has(node) || Boolean(trk?.isLiveNode(node));
  seen.add(node);
  const cl: Descendant = isTextNode(node)
    ? cloneValue(node)
    : {
        ...cloneValue({ ...node, children: undefined }),
        children: node.children.map((c) => cloneDedup(c, trk, rep, seen)),
      };
  if (!dup && rep && (!trk || trk.hasNodeKey(node))) rep(node, cl);
  return cl;
}

const collectRefs = (nodes: readonly Descendant[], out: Set<object>): void => {
  for (const n of nodes) {
    out.add(n);
    if (isElementNode(n)) collectRefs(n.children, out);
  }
};

const withDoc = (
  v: DocumentValue,
  p: {
    readonly chunks?: ChunkedList<Descendant>;
    readonly meta?: DocumentValue['meta'];
    readonly records?: DocumentValue['records'];
    readonly roots?: DocumentValue['roots'];
  }
): DocumentValue =>
  createChunkedDocValue(
    p.chunks ?? getDocMainChunks(v),
    'roots' in p ? p.roots : v.roots,
    'records' in p ? p.records : v.records,
    'meta' in p ? p.meta : v.meta
  );

/** Reads a node at `path` from a DocumentValue without flattening chunked main children. */
export function getNodeAtDoc(
  value: DocumentValue,
  path: Path,
  root?: string
): Descendant | null {
  countWork('pathComponents', path.length);
  if (!path.length) return null;
  if (root !== undefined) {
    const list = isSafeObjectKey(root) ? getOwn(value.roots, root) : undefined;
    return list ? getNodeAt(list, path) : null;
  }
  const top = chunkedGet(getDocMainChunks(value), path[0]);
  return !top
    ? null
    : path.length === 1
      ? top
      : isElementNode(top)
        ? getNodeAt(top.children, path.slice(1))
        : null;
}

export { invertStep, invertSteps };

function replaceAtArray(
  children: readonly Descendant[],
  path: Path,
  upd: (t: Descendant) => Descendant,
  rep?: NodeReplaceObserver
): Descendant[] {
  assertPath(path);
  const d = path.length;
  countWork('allocatedNodes', d);
  const st = new Array<readonly Descendant[]>(d);
  st[0] = children;
  for (let i = 0; i < d - 1; i += 1) {
    const p = st[i][path[i]];
    if (!p || !isElementNode(p)) fail(`Expected element at depth ${i}`);
    st[i + 1] = p.children;
  }
  const tgt = st[d - 1][path[d - 1]];
  if (!tgt) fail(`Missing node [${path}]`);
  let cur = upd(tgt);
  rep?.(tgt, cur);
  for (let i = d - 1; ; i -= 1) {
    countWork('sequence.copy', st[i].length);
    const nx = st[i].slice();
    nx[path[i]] = cur;
    if (!i) return nx;
    const p = st[i - 1][path[i - 1]] as ElementNode;
    cur = { ...p, children: nx };
    rep?.(p, cur);
  }
}

function prepInsert(
  ins: readonly Descendant[],
  rem: readonly Descendant[],
  obs: StepNodeObserver | undefined,
  dedup: boolean,
  fb?: readonly Descendant[]
): readonly Descendant[] {
  const trk = asTrk(obs);
  if (trk) for (const x of rem) trk.unmarkLiveTree(x);
  let out = ins;
  if (dedup && ins.length) {
    const seen = new Set<object>();
    if (!trk && fb) collectRefs(fb, seen);
    const rep = asRep(obs);
    out = ins.map((x) => cloneDedup(x, trk, rep, seen));
  }
  if (trk) for (const x of out) trk.markLiveTree(x);
  return out;
}

function checkSplice(
  list: readonly Descendant[] | ChunkedList<Descendant>,
  idx: number,
  del: number,
  ins: readonly Descendant[],
  obs: StepNodeObserver | undefined,
  exp: readonly Descendant[] | undefined,
  dedup: boolean
): readonly Descendant[] {
  assertIdx(idx, 0, list.length, 'splice index');
  assertIdx(del, 0, list.length - idx, 'splice deleteCount');
  const flat = Array.isArray(list);
  const rem: Descendant[] = [];
  for (let i = 0; i < del; i += 1) {
    const cur = flat
      ? list[idx + i]
      : chunkedGet(list as ChunkedList<Descendant>, idx + i);
    if (cur) rem.push(cur);
    if (exp && i < exp.length && !sameValue(cur, exp[i])) {
      fail(`Stale spliceChildren at ${idx + i}`);
    }
  }
  return prepInsert(
    ins,
    rem,
    obs,
    dedup,
    flat
      ? list
      : asTrk(obs)
        ? undefined
        : chunkedToArray(list as ChunkedList<Descendant>)
  );
}

function patchRec<T extends Record<string, unknown>>(
  base: T,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  mode?: 'element' | 'text'
): T {
  const out: Record<string, unknown> = { ...base };
  const skip = (k: string) =>
    !isSafeObjectKey(k) ||
    (mode !== undefined && (k === 'children' || k === 'text'));
  for (const k of objKeys(prev)) {
    if (
      !skip(k) &&
      !(mode !== undefined && k === 'type') &&
      (!hasOwn(next, k) || next[k] === undefined)
    ) {
      delete out[k];
    }
  }
  for (const k of objKeys(next)) {
    if (skip(k)) continue;
    const v = next[k];
    if (mode !== undefined && k === 'type') {
      if (mode === 'element' && isString(v) && v) out.type = v;
    } else if (v === undefined) delete out[k];
    else out[k] = cloneValue(v);
  }
  return out as T;
}

const namedRoot = (v: DocumentValue, r: string) => {
  assertSafeObjectKey(r, 'root name');
  return getOwn(v.roots, r) ?? fail(`Unknown root "${r}"`);
};

function replaceInRoot(
  v: DocumentValue,
  r: string | undefined,
  path: Path,
  upd: (t: Descendant) => Descendant,
  obs?: StepNodeObserver
): DocumentValue {
  assertPath(path);
  countWork('allocatedNodes');
  const cs =
    r === undefined ? getDocMainChunks(v) : getRootChunks(namedRoot(v, r));
  const i0 = path[0];
  const top = i0 < cs.length ? chunkedGet(cs, i0) : undefined;
  if (!top) fail(`Missing node [${path}]`);
  const rep = asRep(obs);
  const nx =
    path.length === 1
      ? upd(top)
      : isElementNode(top)
        ? {
            ...top,
            children: replaceAtArray(top.children, path.slice(1), upd, rep),
          }
        : fail('Expected element at depth 0');
  rep?.(top, nx);
  const chunks = chunkedSet(cs, i0, nx);
  return withDoc(
    v,
    r === undefined
      ? { chunks }
      : { roots: { ...v.roots, [r]: readChunkedRoot(chunks) } }
  );
}

function spliceInRoot(
  v: DocumentValue,
  r: string | undefined,
  path: Path,
  idx: number,
  del: number,
  ins: readonly Descendant[],
  obs?: StepNodeObserver,
  exp?: readonly Descendant[],
  dedup = false
): DocumentValue {
  assertPath(path, true);
  const spList = (list: readonly Descendant[]) => {
    const prep = checkSplice(list, idx, del, ins, obs, exp, dedup);
    countWork('sequence.copy', list.length - del + prep.length);
    return list.slice(0, idx).concat(prep, list.slice(idx + del));
  };
  if (path.length) {
    return replaceInRoot(
      v,
      r,
      path,
      (n) =>
        isElementNode(n)
          ? { ...n, children: spList(n.children) }
          : fail(`Expected element [${path}]`),
      obs
    );
  }
  if (r === undefined) {
    const cs = getDocMainChunks(v);
    return withDoc(v, {
      chunks: chunkedSplice(
        cs,
        idx,
        del,
        checkSplice(cs, idx, del, ins, obs, exp, dedup)
      ),
    });
  }
  return withDoc(v, { roots: { ...v.roots, [r]: spList(namedRoot(v, r)) } });
}

function applyPointStepToNode(
  n: Descendant,
  s: Extract<
    Step,
    { readonly kind: 'setLeafMarks' | 'setProps' | 'spliceText' }
  >
): Descendant {
  if (s.kind !== 'spliceText') {
    if (s.kind === 'setLeafMarks' && !isTextNode(n)) {
      fail(`Expected text [${s.path}]`);
    }
    return patchRec(
      n,
      s.prev,
      s.next,
      s.kind === 'setProps' && isElementNode(n) ? 'element' : 'text'
    );
  }
  if (!isTextNode(n)) fail(`Expected text [${s.path}]`);
  const rl = s.removed.length;
  assertIdx(s.offset, 0, n.text.length - rl, 'spliceText');
  if (rl > 0 && n.text.slice(s.offset, s.offset + rl) !== s.removed) {
    fail(`Stale spliceText [${s.path}]`);
  }
  return {
    ...n,
    text: n.text.slice(0, s.offset) + s.insert + n.text.slice(s.offset + rl),
  };
}

/** Applies a single canonical Step immutably onto a DocumentValue. */
export function applyStep(
  v: DocumentValue,
  s: Step,
  obs?: StepNodeObserver
): DocumentValue {
  const rep = asRep(obs);
  const trk = asTrk(obs);
  switch (s.kind) {
    case 'setProps':
    case 'setLeafMarks':
    case 'spliceText': {
      return replaceInRoot(
        v,
        s.root,
        s.path,
        (n) => applyPointStepToNode(n, s),
        obs
      );
    }
    case 'spliceChildren': {
      return spliceInRoot(
        v,
        s.root,
        s.path,
        s.index,
        s.removed.length,
        s.insert,
        obs,
        s.removed,
        true
      );
    }
    case 'moveNode': {
      const [fp, fi] = splitPath(s.from);
      const [tp, ti] = splitPath(s.to);
      const n = getNodeAtDoc(v, s.from, s.fromRoot);
      if (!n) fail(`Missing move node [${s.from}]`);
      if (s.fromRoot === s.toRoot && pathEquals(s.from, s.to)) return v;
      return spliceInRoot(
        spliceInRoot(v, s.fromRoot, fp, fi, 1, [], rep),
        s.toRoot,
        tp,
        ti,
        0,
        [n],
        rep
      );
    }
    case 'splitNode': {
      const [pp, idx] = splitPath(s.path);
      const n = getNodeAtDoc(v, s.path, s.root);
      if (!n) fail(`Missing split node [${s.path}]`);
      const rp = (s.props ? cloneValue(s.props) : {}) as Record<
        string,
        unknown
      >;
      let left: Descendant;
      let right: Descendant;
      if (isTextNode(n)) {
        assertIdx(s.position, 0, n.text.length, 'splitNode');
        if (hasOwn(rp, 'type') || hasOwn(rp, 'children')) {
          fail('Invalid splitNode TextNode props');
        }
        left = { ...n, text: n.text.slice(0, s.position) };
        right = { ...rp, text: n.text.slice(s.position) };
      } else {
        assertIdx(s.position, 0, n.children.length, 'splitNode');
        left = { ...n, children: n.children.slice(0, s.position) };
        right = {
          ...rp,
          children: n.children.slice(s.position),
          type: isString(rp.type) ? rp.type : n.type,
        };
      }
      rep?.(n, left);
      trk?.markLiveTree(right);
      return spliceInRoot(v, s.root, pp, idx, 1, [left, right], rep);
    }
    case 'joinNodes': {
      const [pp, idx] = splitPath(s.path);
      if (idx <= 0) fail('Cannot join at 0');
      const a = getNodeAtDoc(v, [...pp, idx - 1], s.root);
      const b = getNodeAtDoc(v, s.path, s.root);
      if (!a || !b) fail(`Missing join nodes [${s.path}]`);
      const txt = isTextNode(a) && isTextNode(b);
      if (!txt && !(isElementNode(a) && isElementNode(b))) {
        fail('Cannot join mismatched nodes');
      }
      const len = txt ? a.text.length : (a as ElementNode).children.length;
      assertIdx(s.position, len, len, 'joinNodes');
      const m: Descendant = txt
        ? { ...a, text: a.text + b.text }
        : {
            ...a,
            children: [
              ...(a as ElementNode).children,
              ...(b as ElementNode).children,
            ],
          };
      if (txt) trk?.unmarkLiveTree(b);
      else trk?.unmarkNode?.(b);
      rep?.(a, m);
      return spliceInRoot(v, s.root, pp, idx - 1, 2, [m], rep);
    }
    case 'rootOp': {
      if (s.root === 'main') fail('Reserved root "main"');
      assertSafeObjectKey(s.root, 'root name');
      const nr = cpNull(v.roots);
      const prep = prepInsert(
        s.op === 'create' ? (s.next ?? []) : [],
        getOwn(v.roots, s.root) ?? [],
        obs,
        true
      );
      if (s.op === 'create') nr[s.root] = prep;
      else delete nr[s.root];
      return withDoc(v, { roots: nonEmpty(nr) });
    }
    case 'recordOp': {
      assertSafeObjectKey(s.collection, 'record collection');
      if (!isString(s.id)) failType('Expected record id');
      const col = getOwn(v.records, s.collection);
      if (s.next === undefined && (!col || !hasOwn(col, s.id))) return v;
      const nc = cpNull(col);
      if (s.next === undefined) delete nc[s.id];
      else nc[s.id] = cloneValue(s.next) as Readonly<Record<string, unknown>>;
      const nr = cpNull(v.records);
      if (nonEmpty(nc)) nr[s.collection] = nc;
      else delete nr[s.collection];
      return withDoc(v, { records: nonEmpty(nr) });
    }
    case 'setMeta': {
      return withDoc(v, {
        meta: nonEmpty(patchRec({ ...v.meta }, s.prev, s.next)),
      });
    }
    default: {
      return v;
    }
  }
}

const prepBatch = (
  list: readonly Descendant[],
  op: BatchSpliceOp,
  obs: StepNodeObserver | undefined,
  exp?: readonly Descendant[]
) => checkSplice(list, op.index, op.deleteCount, op.inserted, obs, exp, true);

/** Applies an atomic `BatchSpliceGroup` in a single CoW spine copy pass. */
export const batchSplice = (
  value: DocumentValue,
  group: BatchSpliceGroup,
  observer?: StepNodeObserver
): DocumentValue =>
  applyBatchSpliceGroupImpl(value, group, observer, (l, op) =>
    prepBatch(l, op, observer)
  );

/** Applies a sequence of canonical Steps with single-pass CoW ancestor spine sharing. */
export const applyGroup = (
  value: DocumentValue,
  steps: readonly Step[],
  observer?: StepNodeObserver
): DocumentValue =>
  applyStepGroup(
    value,
    steps,
    observer,
    applyStep,
    applyPointStepToNode,
    (l, op, exp) => prepBatch(l, op, observer, exp)
  );

/** Applies a sequence of canonical Steps immutably onto a DocumentValue. */
export const applyStepsToValue = (
  value: DocumentValue,
  steps: readonly Step[],
  observer?: StepNodeObserver
): DocumentValue => applyGroup(value, steps, observer);

/** Step application, inversion, and position-mapping helpers exposed on session hosts. */
export const sessionSteps = {
  applyStep,
  invertSteps,
  mapPath,
  mapPoint,
  mapSelection,
};

export { getNodeAt };
