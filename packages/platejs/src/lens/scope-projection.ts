import {
  getElementAt,
  getNodeAt,
  getProjectedCoalescedLeaves,
  getProjectedMaskLayers,
  getProjectedNodeOrigin,
  pathCompare,
  pathEquals,
  pathStartsWith,
} from '../core/clone';
import {
  EDITOR_INTERNALS,
  EMPTY_CHILDREN,
  EMPTY_ROOTS,
  EMPTY_STEPS,
  getDocRootNodes,
  unwrapProjectionOrigin,
  viewToDocumentValue,
} from '../core/commit-pipeline';
import type { Editor } from '../core/editor-types';
import {
  persistedFieldKey,
  readPersistedStateField,
} from '../core/persistence';
import {
  isFunction,
  isPlainObj as isRec,
  isString,
} from '../core/plugin-utils';
import {
  mintRawPath,
  mintRawPoint,
  type RawOpts,
  type RawPath,
  type RawPoint,
  type TxScopeResolver,
} from '../core/scope-coords';
import {
  finalizeScopedTx,
  makeLensError,
  readDocRecord,
  VIEW_LENS_ERROR_FACTORIES,
} from '../core/scope-root';
import { getRootOpt } from '../core/selection-root';
import { normalizeRoot } from '../core/step-validate';
import { getSurfaceRuntime } from '../core/surface-runtime';
import type { Range } from '../core/tree';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import type { Transaction } from '../core/tx-types';
import { optRoot } from '../core/tx-utils';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type Point,
  type ReadView,
  type Selection,
  type Step,
  type TextNode,
} from '../core/types';
import {
  findMatchingBlockIndex,
  type KeySession,
  makeNodeMatcher,
  mapMaskLayers,
  nodeKeyOf,
  walkList,
} from './scope-selection';

type OptRec = Record<string, unknown>;
type NodeTarget = Path | Descendant | NodeKey | string | number;
type RawToProjIndex = {
  readonly byKey: Map<NodeKey, readonly [Descendant, Path]>;
  readonly byNode: WeakMap<object, readonly [Descendant, Path]>;
  readonly byPath: Map<string, readonly [Descendant, Path]>;
};

const kidsAt = (list: readonly Descendant[], p: Path) =>
  p.length ? getElementAt(list, p)?.children : list;
const sameRoot = (a: string | undefined, b: string | undefined) =>
  b === undefined || b === 'main' ? a === undefined || a === 'main' : a === b;
const isIdRef = (v: unknown) =>
  isString(v) ||
  typeof v === 'number' ||
  (isRec(v) && isString(v.id) && !('children' in v));
const prevPath = (p: Path) => [...p.slice(0, -1), (p.at(-1) ?? 1) - 1];

export function wrapProjectedTransaction(
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<OptRec> | null,
  projectView: (
    raw: DocumentValue,
    sel: Selection | null,
    marks: Readonly<OptRec> | null
  ) => ReadView,
  session: KeySession,
  txEditor?: Editor
): Transaction {
  const internals = txEditor ? EDITOR_INTERNALS.get(txEditor) : undefined;
  const vr0 = internals?.getViewFlags().root;
  const defaultRoot = isString(vr0) && vr0 && vr0 !== 'main' ? vr0 : undefined;
  const effRoot = (r?: string) => r ?? defaultRoot ?? 'main';
  const resRoot = (r?: string) => {
    const v = effRoot(r);
    return v === 'main' ? undefined : v;
  };
  let cache: {
    doc?: DocumentValue;
    marks: Readonly<OptRec> | null;
    raw: DocumentValue;
    rawToProj?: Map<string, RawToProjIndex>;
    sel: Selection | null;
    view: ReadView;
  } | null = null;
  const getCache = () => {
    const [raw, sel, marks] = [getRawValue(), getRawSel(), getRawStoredMarks()];
    if (
      !cache ||
      cache.raw !== raw ||
      cache.sel !== sel ||
      cache.marks !== marks
    ) {
      cache = { marks, raw, sel, view: projectView(raw, sel, marks) };
    }
    return cache;
  };
  const getProjDoc = () => {
    const c = getCache();
    c.doc ??= viewToDocumentValue(c.view);
    return c.doc;
  };
  const projKids = (r?: string) =>
    getDocRootNodes(getProjDoc(), normalizeRoot(resRoot(r)));
  const rawKids = (r?: string) =>
    getDocRootNodes(getRawValue(), normalizeRoot(resRoot(r)));

  const scopes = internals?.getViewScopeChain?.();
  const hasLens = Boolean(scopes?.some((s) => Boolean(s.lens)));
  const blockParent = scopes?.find((s) => s.lens?.blockParent)?.lens
    ?.blockParent;
  const errFn = txEditor ? VIEW_LENS_ERROR_FACTORIES.get(txEditor) : undefined;
  const fail = (m: string, c: string): never => {
    throw makeLensError(m, c, errFn);
  };
  const failOut = () =>
    fail(
      'Target is outside the projected view.',
      blockParent ? 'lens-outside-subtree' : 'lens-hidden-node'
    );
  const failRoot = () =>
    fail('Target root is denied by this lens.', 'lens-root-denied');
  const failMask = () =>
    fail(
      'Cannot edit inside a masked text span through this lens.',
      'LENS_MASKED_TEXT_WRITE'
    );
  const parentPath = (r?: string): Path => {
    if (!blockParent || resRoot(r)) return [];
    const i = blockParent(rawKids());
    return i < 0 ? failOut() : [i];
  };
  const hasInsertProjection = Boolean(
    blockParent || scopes?.some((s) => s.lens?.prepareInsert)
  );
  const prepareBlock = (node: Descendant) => {
    let next = node;
    for (const { lens } of scopes ?? []) {
      if (lens?.prepareInsert) next = lens.prepareInsert(next);
    }
    return next;
  };
  const isRootDenied = (r?: string) => {
    const er = resRoot(r);
    if (er === undefined) return false;
    const pRoots = getProjDoc().roots;
    if (pRoots && Object.hasOwn(pRoots, er)) return false;
    const rRoots = getRawValue().roots;
    return Boolean(hasLens || (rRoots && Object.hasOwn(rRoots, er)));
  };

  const tryMapPath = (path: Path, r?: string): RawPath | null => {
    if (!path.length) return mintRawPath(path);
    if (isRootDenied(r)) return null;
    const rRoot = rawKids(r);
    let rl: readonly Descendant[] = rRoot;
    const out: number[] = [];
    if (blockParent && !resRoot(r)) {
      const pi = blockParent(rRoot);
      const host = pi >= 0 ? rRoot[pi] : undefined;
      if (!host || !isElementNode(host)) return null;
      out.push(pi);
      rl = host.children;
    }
    let pl = projKids(r);
    for (let d = 0; d < path.length; d += 1) {
      const seg = path[d];
      const pn = Number.isInteger(seg) && seg >= 0 ? pl[seg] : undefined;
      let ri = pn ? findMatchingBlockIndex(pn, rl, session) : -1;
      if (ri < 0 && pn && isTextNode(pn)) {
        const c0 = getProjectedCoalescedLeaves(pn)?.[0];
        if (c0) ri = findMatchingBlockIndex(c0, rl, session);
      }
      const rest = (k: number) =>
        !hasLens && d > 0 ? mintRawPath([...out, ...path.slice(k)]) : null;
      if (ri < 0) return rest(d);
      out.push(ri);
      if (d + 1 < path.length) {
        const rn = rl[ri];
        if (!isElementNode(pn) || !isElementNode(rn)) return rest(d + 1);
        pl = pn.children;
        rl = rn.children;
      }
    }
    return mintRawPath(out);
  };
  const mapPath = (p: Path, r?: string) =>
    isRootDenied(r) ? failRoot() : (tryMapPath(p, r) ?? failOut());

  const mapInsertPath = (path: Path, r?: string): RawPath => {
    if (!path.length) return mintRawPath(path);
    if (isRootDenied(r)) failRoot();
    const vp = path.slice(0, -1);
    const rp = vp.length ? mapPath(vp, r) : parentPath(r);
    const [pk, rk] = [kidsAt(projKids(r), vp), kidsAt(rawKids(r), rp)];
    const idx = path.at(-1) ?? 0;
    if (!pk || !rk || !Number.isInteger(idx) || idx < 0 || idx > pk.length) {
      return failOut();
    }
    const ref = idx > 0 ? pk[idx - 1] : pk[0];
    if (!ref) return mintRawPath([...rp, rk.length]);
    const t =
      (idx > 0 &&
        isTextNode(ref) &&
        getProjectedCoalescedLeaves(ref)?.at(-1)) ||
      ref;
    const found = findMatchingBlockIndex(t, rk, session);
    if (found === -1) failOut();
    return mintRawPath([...rp, found + (idx > 0 ? 1 : 0)]);
  };

  const mapMovePaths = (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string,
    post = false
  ): readonly [RawPath, RawPath] => {
    const [fr, tr] = [effRoot(fromRoot), effRoot(toRoot)];
    const rawFrom = mapPath(from, fr);
    if (isRootDenied(tr)) failRoot();
    if (fr !== tr || !from.length) return [rawFrom, mapInsertPath(to, tr)];
    const [fp, fi, tp] = [from.slice(0, -1), from.at(-1) ?? 0, to.slice(0, -1)];
    const [rfp, rfi] = [rawFrom.slice(0, -1), rawFrom.at(-1) ?? 0];
    if (from.length === to.length && pathEquals(fp, tp)) {
      const ti = to.at(-1) ?? 0;
      const pSib = kidsAt(projKids(fr), fp) ?? EMPTY_CHILDREN;
      if (!Number.isInteger(ti) || ti < 0 || ti >= pSib.length) failOut();
      if (fi === ti) return [rawFrom, rawFrom];
      const rSib = kidsAt(rawKids(fr), rfp) ?? EMPTY_CHILDREN;
      const rem = pSib.filter((_, i) => i !== fi);
      const after = (n: Descendant) => {
        const ri = findMatchingBlockIndex(n, rSib, session);
        return ri < 0 ? failOut() : ri < rfi ? ri : ri - 1;
      };
      const rti = ti ? after(rem[ti - 1]) + 1 : rem.length ? after(rem[0]) : 0;
      return [rawFrom, mintRawPath([...rfp, rti])];
    }
    if (
      post &&
      to.length > from.length &&
      pathStartsWith(tp, fp) &&
      tp[fp.length] >= fi
    ) {
      const preTo = [...to];
      preTo[fp.length] += 1;
      const pre = mapInsertPath(preTo, tr);
      if (
        pre.length > rawFrom.length &&
        pathStartsWith(pre, rfp) &&
        rfi < pre[rfp.length]
      ) {
        const adj = [...pre];
        adj[rfp.length] -= 1;
        return [rawFrom, mintRawPath(adj)];
      }
      return [rawFrom, pre];
    }
    return [rawFrom, mapInsertPath(to, tr)];
  };

  const liftOffset = (
    pp: Path,
    rp: Path,
    off: number,
    r?: string,
    del = 0,
    write = true,
    biasEnd = false
  ): number => {
    const [pl, rl] = [getNodeAt(projKids(r), pp), getNodeAt(rawKids(r), rp)];
    if (!isTextNode(pl) || !isTextNode(rl) || getProjectedCoalescedLeaves(pl)) {
      return off;
    }
    const layers = getProjectedMaskLayers(pl);
    if (layers?.length) {
      return mapMaskLayers(layers, off, true, {
        biasEnd,
        del,
        onMask: write ? failMask : undefined,
      });
    }
    if (!hasLens || pl.text === rl.text) return off;
    const [c, p] = [rl.text, pl.text];
    const min = Math.min(c.length, p.length);
    let pref = 0;
    let suff = 0;
    while (pref < min && c.charCodeAt(pref) === p.charCodeAt(pref)) pref += 1;
    while (
      suff < min - pref &&
      c.charCodeAt(c.length - 1 - suff) === p.charCodeAt(p.length - 1 - suff)
    ) {
      suff += 1;
    }
    const pEnd = p.length - suff;
    const bad =
      del > 0 ? off < pEnd && off + del > pref : off > pref && off < pEnd;
    if (write && bad) failMask();
    if (off <= pref) return off;
    if (off < pEnd) return biasEnd ? c.length - suff : pref;
    return Math.max(0, off + c.length - p.length);
  };

  const findRawLeaf = (
    target: TextNode,
    bIdx: number,
    r?: string
  ): RawPath | null => {
    const match = makeNodeMatcher(target, session);
    const scan = (list: readonly Descendant[], pre: Path) => {
      for (const [n, p] of walkList(list)) {
        if (isTextNode(n) && match(n)) return mintRawPath([...pre, ...p]);
      }
      return null;
    };
    const rk = rawKids(r);
    const ri = blockParent
      ? parentPath(r)[0]
      : findMatchingBlockIndex(projKids(r)[bIdx], rk, session);
    const blk = ri >= 0 ? rk[ri] : undefined;
    if (blk && isElementNode(blk)) {
      const hit = scan(blk.children, [ri]);
      if (hit) return hit;
    } else if (blk && isTextNode(blk) && match(blk)) return mintRawPath([ri]);
    return scan(rk, []);
  };
  const mapLeafPath = (p: Path, r?: string) => {
    const pn = getNodeAt(projKids(r), p);
    return (isTextNode(pn) && findRawLeaf(pn, p[0] ?? 0, r)) || mapPath(p, r);
  };

  const mapPt = (
    pt: Point,
    r?: string,
    del = 0,
    write = true,
    biasEnd = false
  ): RawPoint => {
    const pl = getNodeAt(projKids(r), pt.path);
    const srcs = isTextNode(pl) ? getProjectedCoalescedLeaves(pl) : undefined;
    const masks = isTextNode(pl) ? getProjectedMaskLayers(pl) : undefined;
    if (hasLens && srcs && masks?.length && write) failMask();
    const lastSrc = srcs?.at(-1);
    if (srcs && lastSrc) {
      const start = Math.max(0, pt.offset);
      let rem = masks?.length
        ? mapMaskLayers(masks, start, true, { biasEnd, del })
        : start;
      let tSrc = lastSrc;
      let tOff = lastSrc.text.length;
      for (const src of srcs) {
        if (del > 0 ? rem < src.text.length : rem <= src.text.length) {
          tSrc = src;
          tOff = rem;
          break;
        }
        rem -= src.text.length;
      }
      tOff = Math.max(0, Math.min(tOff, tSrc.text.length));
      const over = tSrc !== lastSrc && tOff + del > tSrc.text.length;
      if (hasLens && write && del > 0 && over) failOut();
      const lp = findRawLeaf(tSrc, pt.path[0] ?? 0, r);
      if (lp) return mintRawPoint({ ...pt, offset: tOff, path: lp });
    }
    const rp = mapLeafPath(pt.path, r);
    const offset = liftOffset(pt.path, rp, pt.offset, r, del, write, biasEnd);
    return mintRawPoint({ ...pt, offset, path: rp });
  };
  const mapTextPt = (path: Path, offset: number, r?: string, del = 0) => {
    const vr = effRoot(r);
    return mapPt({ offset, path, ...optRoot(resRoot(vr)) }, vr, del);
  };

  const mapRangePts = (rng: Range, r?: string, write = true) => {
    const cmp = pathCompare(rng.anchor.path, rng.focus.path);
    if (write) {
      const chk = (p: Path, o: number, l: number) =>
        liftOffset(p, mapLeafPath(p, r), o, r, l);
      if (cmp === 0 && rng.anchor.offset !== rng.focus.offset) {
        const [a, f] = [rng.anchor.offset, rng.focus.offset];
        chk(rng.anchor.path, Math.min(a, f), Math.abs(f - a));
      } else if (cmp !== 0) {
        const [s, e] =
          cmp < 0 ? [rng.anchor, rng.focus] : [rng.focus, rng.anchor];
        const pk = projKids(r);
        const [sl, el] = [getNodeAt(pk, s.path), getNodeAt(pk, e.path)];
        if (isTextNode(sl) && s.offset < sl.text.length) {
          chk(s.path, s.offset, sl.text.length - s.offset);
        }
        if (isTextNode(el) && e.offset > 0) chk(e.path, 0, e.offset);
        for (const [n, p] of walkList(pk)) {
          if (!isTextNode(n) || !getProjectedMaskLayers(n)?.length) continue;
          if (pathCompare(p, s.path) > 0 && pathCompare(p, e.path) < 0) {
            failMask();
          }
        }
      }
    }
    const back = cmp > 0 || (cmp === 0 && rng.anchor.offset > rng.focus.offset);
    const nonCol = cmp !== 0 || rng.anchor.offset !== rng.focus.offset;
    const anchor = mapPt(rng.anchor, r, 0, write, nonCol && back);
    const focus = mapPt(rng.focus, r, 0, write, nonCol && !back);
    if (write && hasLens && cmp === 0 && !pathEquals(anchor.path, focus.path)) {
      failOut();
    }
    return { ...rng, anchor, focus, ...optRoot(resRoot(r)) };
  };

  const mapSelection = (
    sel: Selection | null,
    write = false,
    rootOv?: string
  ): Selection | null => {
    if (!sel || sel.kind === 'record') return sel;
    const rec = sel as unknown as OptRec;
    const vr = effRoot(getRootOpt(rec) ?? rootOv);
    const r = resRoot(vr);
    if (sel.kind === 'text' || isRangeLike(rec)) {
      return { ...rec, ...mapRangePts(sel as unknown as Range, vr, write) };
    }
    if (isPointLike(rec)) {
      return mapPt(rec, vr, 0, write) as unknown as Selection;
    }
    if (sel.kind === 'multi-range') {
      return {
        ...sel,
        ranges: sel.ranges.map((rng) => mapRangePts(rng, vr, write)),
        ...optRoot(r),
      };
    }
    if (sel.kind === 'node') {
      const ns = sel as unknown as OptRec & {
        readonly anchorPath?: Path;
        readonly focusPath?: Path;
        readonly paths: readonly Path[];
      };
      const out: OptRec = {
        ...ns,
        paths: ns.paths.map((p) => mapPath(p, vr)),
        ...optRoot(r),
      };
      if (Array.isArray(ns.anchorPath)) {
        out.anchorPath = mapPath(ns.anchorPath, vr);
      }
      if (Array.isArray(ns.focusPath)) {
        out.focusPath = mapPath(ns.focusPath, vr);
      }
      return out as unknown as Selection;
    }
    if (sel.kind === 'grid') {
      return { ...sel, tablePath: mapPath(sel.tablePath, vr), ...optRoot(r) };
    }
    return sel;
  };

  const findEntry = (
    target: NodeTarget,
    root: string | undefined,
    matchOrigin: boolean
  ): readonly [Descendant, Path, string | undefined] | undefined => {
    const isKey = isString(target) || typeof target === 'number';
    const ks = isKey ? String(target) : '';
    const origin =
      !isKey && matchOrigin ? unwrapProjectionOrigin(target) : null;
    const vr = root !== undefined ? effRoot(root) : defaultRoot;
    const hasK = (n: object) => {
      const k = nodeKeyOf(session, n);
      return k !== undefined && String(k) === ks;
    };
    const roots =
      vr === undefined
        ? ['main', ...Object.keys(getProjDoc().roots ?? EMPTY_ROOTS)]
        : [vr];
    for (const r of roots) {
      if (r !== 'main' && isRootDenied(r)) continue;
      for (const [n, p] of walkList(projKids(r))) {
        const orig = matchOrigin ? unwrapProjectionOrigin(n) : n;
        const hit = isKey
          ? hasK(n) ||
            (isElementNode(n) && n.id === ks) ||
            (matchOrigin && orig !== n && hasK(orig))
          : n === target || (matchOrigin && orig === origin);
        if (hit) return [n, p, r] as const;
      }
    }
    return undefined;
  };
  const toRawHit = (hit: readonly [Descendant, Path, string | undefined]) => ({
    path: mapPath(hit[1], hit[2]),
    ...optRoot(hit[2] === 'main' && !defaultRoot ? undefined : hit[2]),
  });
  const resolveId = (idOrKey: string | number, r?: string) => {
    const hit = findEntry(idOrKey, r, true);
    if (hit) return toRawHit(hit);
    if (hasLens || blockParent) failOut();
    return null;
  };

  const getIndex = (r?: string): RawToProjIndex => {
    const c = getCache();
    const er = effRoot(r);
    c.rawToProj ??= new Map();
    const existing = c.rawToProj.get(er);
    if (existing) return existing;
    const idx: RawToProjIndex = {
      byKey: new Map(),
      byNode: new WeakMap(),
      byPath: new Map(),
    };
    c.rawToProj.set(er, idx);
    if (isRootDenied(er)) return idx;
    const rRoot = rawKids(er);
    const bind = (n: object, e: readonly [Descendant, Path]) => {
      idx.byNode.set(n, e);
      const k = nodeKeyOf(session, n);
      if (k !== undefined) idx.byKey.set(k, e);
    };
    for (const [n, p] of walkList(projKids(er))) {
      const e: readonly [Descendant, Path] = [n, p];
      const seen = new WeakSet<object>();
      for (
        let cur: unknown = n;
        isRec(cur) && !seen.has(cur);
        cur = getProjectedNodeOrigin(cur)
      ) {
        seen.add(cur);
        bind(cur, e);
      }
      if (isTextNode(n)) {
        for (const src of getProjectedCoalescedLeaves(n) ?? []) {
          bind(src, e);
          bind(unwrapProjectionOrigin(src), e);
        }
      }
      const rp = tryMapPath(p, er);
      if (!rp) continue;
      idx.byPath.set(rp.join(','), e);
      const rn = getNodeAt(rRoot, rp);
      if (rn) bind(rn, e);
    }
    return idx;
  };

  const assertSubtreeFullyVisible = (rawPath: RawPath, r?: string): void => {
    if (!hasLens) return;
    if (isRootDenied(r)) failRoot();
    const pre = parentPath(r);
    if (
      pre.length &&
      (!pathStartsWith(rawPath, pre) || rawPath.length <= pre.length)
    ) {
      failOut();
    }
    const rawNode = getNodeAt(rawKids(r), rawPath);
    if (!rawNode) return failOut();
    const idx = getIndex(r);
    const hit = idx.byPath.get(rawPath.join(',')) ?? idx.byNode.get(rawNode);
    if (!hit) return failOut();
    const verify = (rn: Descendant, pn: Descendant): void => {
      if (isElementNode(rn)) {
        if (!isElementNode(pn) || rn.children.length !== pn.children.length) {
          return failOut();
        }
        for (let i = 0; i < rn.children.length; i += 1) {
          verify(rn.children[i], pn.children[i]);
        }
      } else if (isTextNode(rn)) {
        if (!isTextNode(pn)) return failOut();
        if (getProjectedMaskLayers(pn)?.length || rn.text !== pn.text) {
          failMask();
        }
      }
    };
    verify(rawNode, hit[0]);
  };

  const mapAt = (at: unknown, r?: string, ins = false): unknown => {
    if (at == null) return at;
    if (Array.isArray(at)) {
      return ins ? mapInsertPath(at as Path, r) : mapPath(at as Path, r);
    }
    if (isIdRef(at)) {
      const hit = isRec(at)
        ? resolveId(at.id as string, isString(at.root) ? at.root : r)
        : resolveId(at as string | number, r);
      return hit ? (hit.root !== undefined ? hit : hit.path) : at;
    }
    if (!isRec(at)) return at;
    const isSel =
      isRangeLike(at) ||
      isPointLike(at) ||
      at.kind === 'node' ||
      at.kind === 'multi-range' ||
      at.kind === 'grid';
    if (isSel) return mapSelection(at as unknown as Selection, true, r);
    const expR = getRootOpt(at) ?? r;
    const vr = effRoot(expR);
    if (Array.isArray(at.path)) {
      return {
        ...at,
        path: mapPath(at.path as Path, vr),
        ...optRoot(resRoot(vr)),
      };
    }
    const hit = findEntry(at as NodeTarget, expR, false);
    if (hit) {
      const raw = toRawHit(hit);
      return raw.root !== undefined ? raw : raw.path;
    }
    if (hasLens || blockParent || 'children' in at || 'text' in at) failOut();
    return at;
  };

  const mapOpts = <T extends OptRec | undefined>(
    opts: T,
    ins = false
  ): RawOpts<T> => {
    if (!opts) {
      return (defaultRoot ? { root: defaultRoot } : opts) as RawOpts<T>;
    }
    const expR = isString(opts.root) ? opts.root : undefined;
    const atR = getRootOpt(opts.at);
    const effOptR = expR ?? atR;
    const vr = effRoot(effOptR);
    const r = resRoot(vr);
    const next: OptRec = { ...opts };
    if (expR === undefined && r !== undefined) next.root = r;
    for (const k of ['at', 'after', 'before'] as const) {
      const v = opts[k];
      if (v === undefined) continue;
      const srcR =
        k === 'at' ? (isString(opts.fromRoot) ? opts.fromRoot : effOptR) : expR;
      const m = mapAt(v, srcR, k === 'at' && ins);
      const isHit =
        isRec(m) &&
        Array.isArray(m.path) &&
        !isPointLike(m) &&
        !isRangeLike(m) &&
        isString(m.root);
      if (
        isHit &&
        (expR === undefined || m.root === expR || (k === 'at' && isIdRef(v)))
      ) {
        next[k] = m.path;
        if (expR === undefined) next.root = m.root;
      } else next[k] = m;
    }
    if (Array.isArray(opts.to)) {
      const tr = effRoot(isString(opts.toRoot) ? opts.toRoot : vr);
      next.to = mapAt(opts.to, tr, true);
    }
    if (isFunction(opts.match)) {
      const matchFn = opts.match as (node: Descendant, path: Path) => boolean;
      const mr = effRoot(isString(next.root) ? next.root : (atR ?? vr));
      next.match = (rn: Descendant, rp: Path) => {
        const idx = getIndex(mr);
        const k = nodeKeyOf(session, rn);
        const hit =
          idx.byNode.get(rn) ??
          (k !== undefined ? idx.byKey.get(k) : undefined) ??
          (rp.length ? idx.byPath.get(rp.join(',')) : undefined);
        return hit ? matchFn(hit[0], hit[1]) : false;
      };
    }
    return next as RawOpts<T>;
  };

  const prevAdj = (vp: Path, rp: Path, r?: string) => {
    const [vi, ri] = [vp.at(-1) ?? 0, rp.at(-1) ?? 0];
    return vi > 0 && ri > 0 && tryMapPath(prevPath(vp), r)?.at(-1) === ri - 1;
  };
  const mapJoinPath = (vp: Path, r?: string) => {
    const rp = mapPath(vp, r);
    if ((rp.at(-1) ?? 0) <= 0) return null;
    if (!prevAdj(vp, rp, r)) {
      fail('Cannot join into a hidden sibling.', 'lens-hidden-block-write');
    }
    return rp;
  };
  const mapSplit = (path: Path, pos: number, r?: string) => {
    if (isTextNode(getNodeAt(projKids(r), path))) {
      const pt = mapTextPt(path, pos, r, 0);
      return [pt.path, pt.offset] as const;
    }
    const m = mapInsertPath([...path, pos], r);
    return [m.slice(0, -1), m.at(-1) ?? 0] as const;
  };
  const mapSpan = (p: Path, i: number, n: number, vr: string) => {
    const rps = Array.from({ length: n }, (_, k) => mapPath([...p, i + k], vr));
    return [rps[0].slice(0, -1), rps.map((x) => x.at(-1) ?? 0)] as const;
  };
  const removeDesc = (parent: Path, indices: number[], r?: string) => {
    const sorted = Array.from(new Set(indices)).sort((a, b) => b - a);
    for (const ri of sorted) rawTx.removeNodes(parent, ri, 1, r);
    return sorted;
  };
  const mapArg0 = (p: Path, r: string | undefined, leaf = false) =>
    Array.isArray(p) ? (leaf ? mapLeafPath(p, r) : mapPath(p, r)) : p;

  const resolver: TxScopeResolver = {
    assertSubtreeFullyVisible,
    canJoinAt: (vp, r) => {
      const vr = effRoot(r);
      const rp = vp.length ? tryMapPath(vp, vr) : null;
      return Boolean(rp && prevAdj(vp, rp, vr));
    },
    defaultRoot,
    findRawPathForNode: (node, r) => {
      const hit = findEntry(node as NodeTarget, r, false);
      return hit ? toRawHit(hit).path : undefined;
    },
    findViewEntry: (t, r, m) => {
      const hit = findEntry(t as NodeTarget, r, m);
      return hit
        ? ([hit[0], hit[1], hit[2] === 'main' ? undefined : hit[2]] as const)
        : undefined;
    },
    getViewChildren: projKids,
    getViewDoc: getProjDoc,
    getViewSelection: () => getCache().view.selection,
    getViewStoredMarks: () => getCache().view.storedMarks,
    hasInsertProjection,
    isProjected: true,
    prepareInsertBlock: prepareBlock,
    readViewRecord: (col, id) => readDocRecord(getProjDoc(), col, id),
    resolveRoot: resRoot,
    toRawAt: mapAt,
    toRawLeafPath: mapLeafPath,
    toRawMovePaths: mapMovePaths,
    toRawOpts: mapOpts,
    toRawPath: (p, u, r) =>
      u === 'insert' ? mapInsertPath(p, r) : mapPath(p, r),
    toRawPoint: mapPt,
    toRawSelection: mapSelection,
    toRawTextPoint: mapTextPt,
    txEditor,
  };

  const fieldOk = (k?: string) =>
    !txEditor ||
    getSurfaceRuntime(txEditor)?.isStateFieldAllowed?.(k) !== false;
  const overrides: OptRec = {
    children: (r?: string) => projKids(r),
    deleteText: (p: Path, off: number, len: number, r?: string) => {
      const pt = mapTextPt(p, off, r, len);
      rawTx.deleteText(pt.path, pt.offset, len, resRoot(r));
    },
    getField: <T>(f: { initial: () => T; key?: string }): T => {
      if (!fieldOk(f.key)) return f.initial();
      const key = persistedFieldKey(f);
      return key
        ? readPersistedStateField(getProjDoc(), key, f)
        : rawTx.getField(f);
    },
    getValue: getProjDoc,
    insertNode: (p: Path, n: Descendant, r?: string) =>
      rawTx.insertNode(mapArg0(p, r), n, resRoot(r)),
    insertNodes: (
      p: Path,
      idx: number,
      list: readonly Descendant[],
      r?: string
    ) => {
      const vr = effRoot(r);
      const m = mapInsertPath([...p, idx], vr);
      const ns =
        !p.length && hasInsertProjection ? list.map(prepareBlock) : list;
      rawTx.insertNodes(m.slice(0, -1), m.at(-1) ?? 0, ns, resRoot(vr));
    },
    insertText: (
      a: Path | string,
      b?: number | OptRec,
      c?: string,
      r?: string
    ) => {
      if (isString(a)) {
        (rawTx.insertText as (...x: unknown[]) => void).call(
          rawTx,
          a,
          mapOpts(isRec(b) ? b : undefined)
        );
        return;
      }
      const pt = mapTextPt(a, typeof b === 'number' ? b : 0, r, 0);
      rawTx.insertText(pt.path, pt.offset, c as string, resRoot(r));
    },
    joinNodes: (p: Path, r?: string) => {
      const vr = effRoot(r);
      const rp = mapJoinPath(p, vr);
      if (rp) rawTx.joinNodes(rp, resRoot(vr));
    },
    moveNode: (from: Path, to: Path, fr?: string, tr?: string) => {
      const [rf, rt] = mapMovePaths(from, to, fr, tr, true);
      rawTx.moveNode(rf, rt, resRoot(fr), resRoot(tr));
    },
    pushStep: (step: Step) => {
      const stepRec = step as unknown as OptRec;
      const emit = (patch: OptRec, withRoot = true) => {
        const r = withRoot
          ? resRoot('root' in step ? step.root : undefined)
          : undefined;
        const same =
          (!withRoot || sameRoot(stepRec.root as string | undefined, r)) &&
          Object.entries(patch).every(([k, v]) => {
            if (k === 'fromRoot' || k === 'toRoot') {
              return sameRoot(
                stepRec[k] as string | undefined,
                v as string | undefined
              );
            }
            if (k === 'path' || k === 'from' || k === 'to') {
              return pathEquals(v as Path, stepRec[k] as Path);
            }
            return v === stepRec[k];
          });
        rawTx.pushStep(
          same ? step : { ...step, ...patch, ...(withRoot && optRoot(r)) }
        );
      };
      if (step.kind === 'moveNode') {
        const [frv, trv] = [effRoot(step.fromRoot), effRoot(step.toRoot)];
        const [fr, tr] = [resRoot(frv), resRoot(trv)];
        const [from, to] = mapMovePaths(step.from, step.to, frv, trv, true);
        const patch: OptRec = { from, to };
        if (fr !== undefined) patch.fromRoot = fr;
        if (tr !== undefined) patch.toRoot = tr;
        emit(patch, false);
        return;
      }
      if (step.kind === 'setSelection') {
        emit(
          {
            next: mapSelection(step.next, false),
            prev: mapSelection(step.prev, false),
          },
          false
        );
        return;
      }
      const vr = 'root' in step ? effRoot(step.root) : (defaultRoot ?? 'main');
      const r = resRoot(vr);
      if (step.kind === 'spliceText') {
        const pt = mapTextPt(step.path, step.offset, vr, step.removed.length);
        emit({ offset: pt.offset, path: pt.path });
      } else if (step.kind === 'spliceChildren') {
        const ins =
          !step.path.length && hasInsertProjection
            ? step.insert.map(prepareBlock)
            : step.insert;
        if (!step.removed.length) {
          const m = mapInsertPath([...step.path, step.index], vr);
          emit({ index: m.at(-1) ?? 0, insert: ins, path: m.slice(0, -1) });
        } else {
          const [rParent, rIdxs] = mapSpan(
            step.path,
            step.index,
            step.removed.length,
            vr
          );
          if (rIdxs.every((ri, k) => k === 0 || ri === rIdxs[0] + k)) {
            emit({ index: rIdxs[0], insert: ins, path: rParent });
          } else {
            const sorted = removeDesc(rParent, rIdxs, r);
            if (ins.length) {
              rawTx.insertNodes(rParent, sorted.at(-1) ?? 0, ins, r);
            }
          }
        }
      } else if (step.kind === 'splitNode') {
        const [path, position] = mapSplit(step.path, step.position, vr);
        emit({ path, position });
      } else if (step.kind === 'joinNodes') {
        const rp = mapJoinPath(step.path, vr);
        if (!rp) return;
        const [pv, pr] = [prevPath(step.path), prevPath(rp)];
        const [prn, ppn] = [
          getNodeAt(rawKids(vr), pr),
          getNodeAt(projKids(vr), pv),
        ];
        let { position } = step;
        if (isElementNode(prn)) {
          position =
            isElementNode(ppn) && step.position === ppn.children.length
              ? prn.children.length
              : (mapInsertPath([...pv, step.position], vr).at(-1) ??
                step.position);
        } else if (isTextNode(prn)) {
          position = liftOffset(pv, pr, step.position, vr, 0);
        }
        emit({ path: rp, position });
      } else if ('path' in step && Array.isArray(step.path)) {
        const path =
          step.kind === 'setLeafMarks'
            ? mapLeafPath(step.path, vr)
            : mapPath(step.path, vr);
        emit({ path });
      } else rawTx.pushStep(step);
    },
    removeNodes: (p: Path, idx: number, count: number, r?: string) => {
      if (count <= 0) return;
      const vr = effRoot(r);
      const [parent, idxs] = mapSpan(p, idx, count, vr);
      removeDesc(parent, idxs, resRoot(vr));
    },
    selection: () =>
      getCache().view.selection as ReturnType<Transaction['selection']>,
    setField: <T>(f: { initial: () => T; key?: string }, value: T) => {
      if (!fieldOk(f.key)) {
        fail(
          `State field "${f.key ?? ''}" write denied by lens.`,
          f.key
            ? `lens-state-field-denied:${f.key}`
            : 'lens-state-fields-denied'
        );
      }
      rawTx.setField(f, value);
    },
    setLeafMarks: (p: Path, m: Readonly<OptRec>, r?: string) =>
      rawTx.setLeafMarks(mapArg0(p, r, true), m, resRoot(r)),
    setNodeProps: (p: Path, props: Readonly<OptRec>, r?: string) =>
      rawTx.setNodeProps(mapArg0(p, r), props, resRoot(r)),
    setSelection: (sel: Selection | null) =>
      rawTx.setSelection(mapSelection(sel, false)),
    splitLeaf: (p: Path, pos: number, r?: string) => {
      const pt = mapTextPt(p, pos, r, 0);
      rawTx.splitLeaf(pt.path, pt.offset, resRoot(r));
    },
    splitNode: (p: Path, pos: number, props?: Readonly<OptRec>, r?: string) => {
      const vr = effRoot(r);
      const [rp, rPos] = mapSplit(p, pos, vr);
      rawTx.splitNode(rp, rPos, props, resRoot(vr));
    },
  };

  return finalizeScopedTx(rawTx, overrides, resolver, {
    steps: { configurable: true, enumerable: true, value: EMPTY_STEPS },
  });
}
