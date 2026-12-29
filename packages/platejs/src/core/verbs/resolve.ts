import { chunkedGet, getDocMainChunks } from '../chunk-list';
import {
  assertSafeObjectKey as assertKey,
  cloneValue as clone,
  getNodeAt,
  getOwn,
  hasSameLeafMarks as sameMarks,
  isSafeObjectKey as safeKey,
  pathCompare as pathCmp,
  pathEquals,
  pathIsAncestor as isAnc,
  pathStartsWith as startsWith,
  sameValue,
} from '../clone';
import type { Editor } from '../editor-types';
import type { Facet } from '../facet';
import {
  contributionFacet,
  gridReplaceFacet,
  schemaFacet,
  sliceRebaseFacet,
} from '../facets';
import { findInTxDraft } from '../node-index';
import * as NQ from '../node-query';
import { collectNodeText as nodeText } from '../node-query';
import {
  assertEnvelopeSchema,
  validateSharedStateRecords,
} from '../persistence';
import * as PU from '../plugin-utils';
import { isNumber, isObj, isString } from '../plugin-utils';
import { LockPolicyPort } from '../ports';
import {
  nodesBlock,
  nodesBlocks,
  nodesEntries,
  nodesGet,
} from '../queries/nodes';
import { pointsEnd, pointsStart } from '../queries/points';
import { textString } from '../queries/text';
import { type Reader, readStateOf } from '../reader';
import { isInline } from '../repair';
import * as SC from '../scope-coords';
import {
  getTxScope,
  mintRawPath as rawP,
  RAW_ROOT_PATH as ROOT_P,
  rawChild,
  type RawOpts,
  rawParent,
  rawParentAndIndex as parentIdx,
  type RawPath as RP,
  type TxScopeResolver as Scope,
} from '../scope-coords';
import { selectedCells, TABLE_BOUNDARY_TYPES } from '../selected-cells';
import {
  explicitRootOf as expRoot,
  resolveSelectionRoot,
  trySelectionRoot,
} from '../selection-root';
import { allocateElementId } from '../session';
import { normalizeRoot as normR } from '../step-validate';
import { getNodeAtDoc } from '../steps';
import * as TD from '../tx-delete';
import {
  isPointLike,
  isRangeExpanded as isExp,
  isRangeLike,
  orderRangePoints as orderPts,
} from '../tx-delete';
import * as TI from '../tx-internal';
import { draftNode, getTxDraft } from '../tx-internal';
import * as TO from '../tx-operations';
import {
  canInsertNodesAt as canInsert,
  childrenAt as kidsAt,
  findEdgeTextPoint as edgePt,
  getNode,
  getRootChildren as rootKids,
  matchingTextSelection as matchSel,
  resolveTxTarget,
} from '../tx-operations';
import * as TS from '../tx-selection';
import {
  selectEdge,
  setCollapsedSelection as collapseTo,
  setSelection,
} from '../tx-selection';
import type {
  NodeLocation,
  RecordCollectionRef as RRef,
  Transaction as Tx,
  TxDraft as Draft,
  TxPathOpts,
} from '../tx-types';
import * as TU from '../tx-utils';
import {
  dedupeNodeSelectionPaths as dedupePaths,
  optRoot,
  readRootSafe as readR,
} from '../tx-utils';
import {
  type Descendant as Desc,
  type DocumentValue as DocVal,
  type ElementNode as El,
  isElementNode as isEl,
  isTextNode as isTxt,
  type NodeKey,
  type Path,
  type Point as Pt,
  type Selection as Sel,
  type TextNode as Txt,
} from '../types';
import { applyCopyPropertyPolicies as applyCopyPolicies } from '../validate-border';

type NodesSetOpts = {
  readonly at?: any;
  readonly match?: MatchFn;
  readonly root?: string;
  readonly split?: boolean;
  readonly type?: unknown;
  readonly voids?: boolean;
};

type Rec = Record<string, unknown>;
type RO<T> = Readonly<T>;
type AtLoc = Path | Pt | Sel | NodeKey | string;
type AtTarget = Path | Pt | Sel | null;
type AtRoot = { readonly at?: AtLoc; readonly root?: string };
type AnyAtRoot = { readonly at?: any; readonly root?: string };
type SelAtRoot = { readonly at?: AtTarget; readonly root?: string };
type MatchFn<N = Desc> = (node: N, path: Path) => boolean;
type PtRoot = Pt & { readonly root?: string };
type TextRange = { anchor: PtRoot; focus: PtRoot; root?: string };
type WrapOpts = TxPathOpts & {
  readonly match?: MatchFn;
  readonly replace?: boolean;
  readonly split?: boolean;
};
type SliceHook = {
  afterDuplicate?: (c: any) => void;
  beforeDuplicate?: (c: any) => Path | false | undefined;
  diffNodeId?: (n: El) => string | null;
  onCopyRoot?: (items: Desc[]) => Desc[];
  onMaxLengthTrim?: (pairs: any, nodes: readonly Desc[]) => readonly Desc[];
  rootKeyPrefix?: (
    k: string,
    nodes: readonly Desc[],
    alloc: () => string
  ) => string | undefined;
};

const isArr = Array.isArray;
const { entries: entriesOf, hasOwn, keys: keysOf } = Object;
const asList = <T>(v: T | readonly T[]): readonly T[] =>
  isArr(v) ? v : [v as T];
const emptyBlk = (type = 'paragraph'): El => ({
  children: [{ text: '' }],
  type,
});
const isMain = (r?: string) => !r || r === 'main';
const isParaType = (t: string) => t === 'paragraph' || t === 'p';
const isVoid = (d: Draft, n: unknown): boolean =>
  isEl(n) && d.activeSchema.isVoid(n.type);
const isBlk = (d: Draft, n: unknown): n is El =>
  isEl(n) && !d.activeSchema.isInline(n.type);
const isBlkEl = (d: Draft, n: unknown): n is El =>
  isBlk(d, n) && !d.activeSchema.isVoid(n.type);
const isEmptyTxt = (n: unknown): n is El =>
  isEl(n) && n.children.every((c) => isTxt(c) && !c.text.length);
const allows = (d: Draft, parent: string, child: string) =>
  d.activeSchema.allowsElementType(parent, child);
const allowsAll = (d: Draft, type: string, list: readonly Desc[]) =>
  list.every((n) => !isEl(n) || allows(d, type, n.type));
const docAt = (d: Draft, p: Path, r?: string) =>
  getNodeAtDoc(d.curValue, p, normR(r));
const docGet = (d: Draft) => (p: Path, r?: string) => docAt(d, p, r);
const facetOf = <T>(d: Draft, f: Facet<any, readonly T[]>): readonly T[] =>
  d.params.plugins?.getFacet(f) ?? [];
const txtSel = (anchor: Pt, focus: Pt, r?: string): Sel => ({
  anchor,
  focus,
  kind: 'text',
  ...optRoot(r),
});
const lowestBlks = (t: Tx, at: any, r?: string, match?: any) =>
  nodesBlocks(t, {
    at,
    ...(match ? { match } : {}),
    mode: 'lowest',
    ...optRoot(r),
  });
const isHidden = (s: Scope | undefined, d: Draft, hasAt = false) =>
  Boolean(
    s?.isProjected && !hasAt && d.curSel !== null && !s.getViewSelection()
  );
const isIntercepted = (
  d: Draft,
  verb: (...a: any[]) => unknown,
  ...a: unknown[]
) => TI.runVerbInterceptor(d, verb, [d.txHandle, ...a]) !== TI.NOT_INTERCEPTED;
const scopedOpts = (tx: Tx, s: Scope | undefined, raw: unknown) =>
  isObj(raw)
    ? SC.resolveScopeOpts(tx, raw)
    : s?.defaultRoot
      ? ({ root: s.defaultRoot } as Rec)
      : undefined;
const prepInsert = (s: Scope, nodes: Desc | readonly Desc[]) =>
  isArr(nodes)
    ? nodes.map(s.prepareInsertBlock)
    : s.prepareInsertBlock(nodes as Desc);
function enterVerb<T extends Rec | undefined>(
  tx: Tx,
  verb: (...a: any[]) => unknown,
  opts: T,
  ...extra: unknown[]
):
  | { readonly d: Draft; readonly o: RawOpts<T>; readonly t: Tx }
  | { readonly ret: boolean } {
  const d = getTxDraft(tx);
  const o = SC.resolveVerbOpts(tx, d, opts);
  if (o === SC.HIDDEN_VIEW_SEL) return { ret: false };
  const hit = TI.runVerbInterceptor(d, verb, [d.txHandle, ...extra, o]);
  return hit !== TI.NOT_INTERCEPTED
    ? { ret: Boolean(hit) }
    : { d, o, t: d.txHandle };
}
const insertSelect = (
  d: Draft,
  pp: RP,
  idx: number,
  nodes: readonly Desc[],
  r?: string,
  toEnd = true
): true => {
  d.txHandle.insertNodes(pp, idx, nodes, r);
  selectEdge(d, rawChild(pp, idx + (toEnd ? nodes.length - 1 : 0)), r, toEnd);
  return true;
};
const splitOrEmptyBlk = (
  t: Tx,
  bp: RP,
  owner: Desc | null,
  pos: number,
  count: number,
  after: boolean,
  r?: string
) => {
  if (after ? pos >= count : pos <= 0) {
    const [p, idx] = parentIdx(bp);
    t.insertNodes(
      p,
      idx + (after ? 1 : 0),
      [emptyBlk(isEl(owner) ? owner.type : 'paragraph')],
      r
    );
  } else {
    t.splitNode(bp, pos, undefined, r);
  }
};
const rmPaths = (d: Draft, paths: readonly Path[], r?: string) => {
  for (let i = paths.length - 1; i >= 0; i -= 1) {
    const [p, idx] = TU.parentAndIndex(paths[i]);
    d.txHandle.removeNodes(p, idx, 1, r);
  }
};
const locPath = (
  d: Draft,
  at: unknown,
  r?: string
): { readonly path: RP; readonly root?: string } | null => {
  if (isArr(at)) return { path: rawP(at as Path), ...optRoot(normR(r)) };
  const fromHit = (h: ReturnType<typeof findInTxDraft>) =>
    h ? { path: rawP(h.entry[1]), ...optRoot(normR(h.root ?? r)) } : null;
  if (isString(at) || isNumber(at)) return fromHit(findInTxDraft(d, at, r));
  if (!isObj(at)) return null;
  if (isString(at.id) && !('children' in at)) {
    return locPath(d, at.id, r ?? expRoot(at));
  }
  const p = isArr(at.path)
    ? at.path
    : isObj(at.anchor) && isArr(at.anchor.path)
      ? at.anchor.path
      : null;
  return p
    ? { path: rawP(p as Path), ...optRoot(normR(r ?? expRoot(at))) }
    : 'children' in at || 'text' in at
      ? fromHit(findInTxDraft(d, at, r))
      : null;
};
const selectBlkStart = (d: Draft, p: RP, r?: string) =>
  collapseTo(
    d,
    edgePt(d, p, false, r) ?? SC.makeRawPoint(rawChild(p, 0), 0, r),
    r
  );
const activeTextPt = (d: Draft, at?: AtTarget, r?: string, hasR = false) => {
  const nr = normR(r);
  const optR = hasR ? (nr ?? 'main') : undefined;
  if (isRangeLike(at) || isPointLike(at)) {
    const root = resolveTxTarget(d, optR, at);
    if (root === TD.INVALID_ROOT) return null;
    const pt = isRangeLike(at) ? at.anchor : at;
    return { offset: pt.offset, path: rawP(pt.path), root };
  }
  const sel = !isArr(at) && matchSel(d, optR, nr);
  if (sel) {
    const [s] = orderPts(sel.anchor, sel.focus);
    return {
      offset: s.offset,
      path: rawP(s.path),
      root: hasR ? nr : normR(sel.root),
    };
  }
  const last = edgePt(d, isArr(at) ? rawP(at) : ROOT_P, true, nr);
  return last ? { offset: last.offset, path: last.path, root: nr } : null;
};
const matchAnc = (
  d: Draft,
  p: RP,
  r: string | undefined,
  match: MatchFn,
  minLen = 1
) => {
  const h = NQ.findAncestor(docGet(d), p, r, null, match, p.length - 1, minLen);
  return h ? ([SC.rawSlice(p, 0, h[1].length), h[0], r] as const) : null;
};
const enclBlk = (d: Draft, p: RP, r?: string): RP =>
  SC.rawSlice(
    p,
    0,
    NQ.enclosingBlockPath(docGet(d), d.activeSchema, p, r).length
  );
const nodeSelAt = (d: Draft, at: unknown) =>
  at === undefined && d.curSel?.kind === 'node'
    ? d.curSel
    : isObj(at) && !isArr(at) && at.kind === 'node' && isArr(at.paths)
      ? (at as { readonly paths: readonly Path[]; readonly root?: string })
      : null;
const nodeTarget = (d: Draft, at: unknown, r?: string) => {
  const loc = locPath(d, at ?? d.curSel, r);
  return loc &&
    at === undefined &&
    loc.path.length > 1 &&
    isTxt(getNode(d, loc.path, loc.root))
    ? { path: rawParent(loc.path), root: loc.root }
    : loc;
};
const wrapTarget = (
  d: Draft,
  opts?: { at?: Path; match?: MatchFn; root?: string }
) => {
  const r = resolveTxTarget(d, opts?.root, opts?.at);
  if (r === TD.INVALID_ROOT) return null;
  if (opts?.at) {
    const p = rawP(opts.at);
    const n = p.length ? getNode(d, p, r) : null;
    return n ? ([p, n, r] as const) : null;
  }
  const sel = matchSel(d, opts?.root, r);
  if (!sel?.anchor.path.length) return null;
  const ap = rawP(sel.anchor.path);
  if (opts?.match) return matchAnc(d, ap, r, opts.match);
  const at = SC.rawSlice(ap, 0, 1);
  const n = getNode(d, at, r);
  return n ? ([at, n, r] as const) : null;
};
const spliceRemap = (
  d: Draft,
  pp: RP,
  idx: number,
  del: number,
  repl: readonly Desc[],
  r: string | undefined,
  matches: (p: Path) => boolean,
  remap: (p: Path) => Path
) => {
  const prev = d.curSel;
  TO.removeNodes(d, pp, idx, del, r);
  if (repl.length) TO.insertNodes(d, pp, idx, repl, r);
  if (
    d.curSel === null &&
    prev?.kind === 'text' &&
    normR(prev.root) === r &&
    matches(prev.anchor.path) &&
    matches(prev.focus.path)
  ) {
    setSelection(
      d,
      txtSel(
        { offset: prev.anchor.offset, path: remap(prev.anchor.path) },
        { offset: prev.focus.offset, path: remap(prev.focus.path) },
        r
      )
    );
  }
};
const replaceWrap = (
  d: Draft,
  opts: WrapOpts | undefined,
  build: (n: Desc, at: RP) => readonly Desc[] | null,
  matchP: (at: RP, p: Path) => boolean,
  remap: (at: RP, pp: RP, idx: number, p: Path) => Path
) => {
  const hit = wrapTarget(d, opts);
  if (!hit) return false;
  const [at, target, r] = hit;
  const next = build(target, at);
  const slot =
    at.length === 1 && isMain(r)
      ? d.activeSchema.rootConstraint?.prefix[at[0]]
      : undefined;
  if (
    !next ||
    (slot &&
      (next.length !== 1 || !isEl(next[0]) || next[0].type !== slot.type)) ||
    (next.length && !canInsert(d, rawParent(at), next, r))
  ) {
    return false;
  }
  const [pp, idx] = parentIdx(at);
  spliceRemap(
    d,
    pp,
    idx,
    1,
    next,
    r,
    (p) => matchP(at, p),
    (p) => remap(at, pp, idx, p)
  );
  return true;
};
const adjVoidBlk = (d: Draft, pt: Pt, r?: string, back = true) => {
  const blk =
    pt.path.length >= 2 ? nodesBlock(d.txHandle, { at: pt, root: r }) : null;
  if (!blk) return null;
  const bp = rawP(blk[1]);
  const [pp, idx] = parentIdx(bp);
  const edge = edgePt(d, bp, !back, r);
  if (!edge || isExp(pt, edge) || (back && !idx)) return null;
  const adj = rawChild(pp, idx + (back ? -1 : 1));
  const n = getNode(d, adj, r);
  return isEl(n) &&
    isVoid(d, n) &&
    d.activeSchema.getElementBehavior(n.type).selectable
    ? edgePt(d, adj, back, r)
    : null;
};
const mergeLeaves = (
  d: Draft,
  pp: Path,
  r?: string,
  from = 1,
  to = Infinity
) => {
  const nr = normR(r);
  const node = pp.length ? draftNode(d, pp, nr) : null;
  if (!isEl(node) || node.children.length <= 1) return;
  for (let i = Math.min(node.children.length - 1, to); i >= from; i -= 1) {
    const cur = draftNode(d, pp, nr);
    if (!isEl(cur) || i >= cur.children.length) continue;
    const [a, b] = [cur.children[i - 1], cur.children[i]];
    if (isTxt(a) && isTxt(b) && sameMarks(a, b)) {
      d.txHandle.joinNodes([...pp, i], nr);
    }
  }
};
const mergeParents = (d: Draft, paths: readonly Path[], r?: string) => {
  const seen = new Map<string, Path>();
  for (const p of paths) {
    if (p.length > 1) seen.set(p.slice(0, -1).join(','), p.slice(0, -1));
  }
  for (const p of [...seen.values()].sort(
    (a, b) => b.length - a.length || pathCmp(b, a)
  )) {
    mergeLeaves(d, p, r);
  }
};
const patchEntries = (
  d: Draft,
  entries: ReadonlyArray<readonly [Desc, Path]>,
  props: RO<Rec>,
  r?: string
) => {
  const touched: Path[] = [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const [n, p] = entries[i];
    if (isTxt(n)) {
      d.txHandle.setLeafMarks(p, props, r);
      touched.push(p);
    } else d.txHandle.setNodeProps(p, props, r);
  }
  mergeParents(d, touched, r);
};
const coalesceLeaves = (list: readonly Desc[]): Desc[] => {
  const out: Desc[] = [];
  for (const n of list) {
    if (isTxt(n)) {
      const prev = out.at(-1);
      if (isTxt(prev) && sameMarks(prev, n)) {
        out[out.length - 1] = { ...prev, text: prev.text + n.text };
      } else out.push(n);
    } else {
      out.push({ ...n, children: coalesceLeaves(n.children) });
    }
  }
  return out;
};
const rootTextLen = (d: Draft, r?: string) =>
  TI.getRawChildren(d, r).reduce((sum, n) => sum + nodeText(n).length, 0);
const beginSuggest = (d: Draft) => {
  if (d.txTags?.has('authored:propose')) return true;
  if (!d.params.isSuggesting?.()) return false;
  d.txHandle.tags.add('authored:propose');
  return true;
};
const splitForIns = (d: Draft, pt: Pt, r?: string) => {
  const idx = pt.path.at(-1) ?? 0;
  const leaf = draftNode(d, pt.path, r);
  if (!isTxt(leaf) || !leaf.text.length || !(pt.offset > 0)) return idx;
  if (pt.offset < leaf.text.length) d.txHandle.splitLeaf(pt.path, pt.offset, r);
  return idx + 1;
};
const insertInlineAt = (
  d: Draft,
  pt: Pt,
  nodes: readonly Desc[],
  r?: string,
  opts?: { explicitPoint?: boolean; select?: boolean }
) => {
  const pp = pt.path.slice(0, -1);
  const idx = splitForIns(d, pt, r);
  const parent = draftNode(d, pp, r);
  const sibs = isEl(parent) ? parent.children : [];
  const nextSib = sibs[idx];
  const out: Desc[] = [];
  for (const item of opts ? nodes : coalesceLeaves(nodes)) {
    if (
      (!opts || !out.length) &&
      isInline(d, item) &&
      !isTxt(out.at(-1) ?? sibs[idx - 1])
    ) {
      out.push({ text: '' });
    }
    out.push(item);
  }
  const last = out.at(-1);
  const lastIdx = idx + out.length - 1;
  const endsInl = isInline(d, last);
  if (endsInl && !isTxt(nextSib)) out.push({ text: '' });
  d.txHandle.insertNodes(pp, idx, out, r);
  const trail = [...pp, lastIdx + 1];
  const endPt =
    isVoid(d, last) && (opts ? !opts.select : endsInl)
      ? isTxt(draftNode(d, trail, r))
        ? { offset: 0, path: trail, ...optRoot(r) }
        : null
      : edgePt(d, rawP([...pp, lastIdx]), true, r);
  if (opts && isTxt(last) && isTxt(nextSib) && sameMarks(last, nextSib)) {
    d.txHandle.joinNodes(trail, r);
  }
  if (endPt && !(opts?.explicitPoint && opts.select === false)) {
    collapseTo(d, endPt, r);
  }
  if (!opts) mergeLeaves(d, pp, r, Math.max(1, idx), idx + out.length);
};
const sliceHooks = (d: Draft): readonly SliceHook[] =>
  facetOf(d, contributionFacet)
    .filter((i) => i.id === 'slice.transform' && isObj(i.value))
    .map((i) => i.value as SliceHook);
const mapRootRefs = (
  list: readonly Desc[],
  resolveRef: (ref: string, n: El, slot: string) => string | undefined,
  transformEl?: (n: El) => El
): Desc[] =>
  list.map((item) => {
    if (!isEl(item)) return transformEl ? clone(item) : item;
    const node = transformEl ? transformEl(clone(item)) : item;
    let nextCr: Record<string, string | undefined> | undefined;
    if (isObj(node.childRoots)) {
      for (const [slot, ref] of entriesOf(node.childRoots)) {
        const m = isString(ref) ? resolveRef(ref, node, slot) : undefined;
        if (m !== undefined) (nextCr ??= { ...node.childRoots })[slot] = m;
      }
    }
    const children = mapRootRefs(node.children, resolveRef, transformEl);
    return transformEl || nextCr || children !== node.children
      ? { ...node, ...(nextCr ? { childRoots: nextCr } : {}), children }
      : node;
  });
const copyPolicies = (d: Draft, list: readonly Desc[]) =>
  d.activeSchema.hasPropertyValidators
    ? applyCopyPolicies(d, list)
    : (list as Desc[]);
const skipProp = (target: El, k: string) =>
  k === 'children' || (target.id === undefined && k === 'id');
const nodesEq = (a?: Desc, b?: Desc): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  if (!isEl(a) || !isEl(b)) return sameValue(a, b);
  return (
    a.type === b.type &&
    a.children.length === b.children.length &&
    keysOf(a).every(
      (k) => skipProp(b, k) || (hasOwn(b, k) && sameValue(a[k], b[k]))
    ) &&
    keysOf(b).every((k) => skipProp(b, k) || hasOwn(a, k)) &&
    a.children.every((c, i) => nodesEq(c, b.children[i]))
  );
};
const copyWithRoots = (
  d: Draft,
  nodes: readonly Desc[],
  fork?: Map<string, string>
): Desc[] => {
  const used = new Set([
    ...keysOf(d.curValue.roots ?? {}),
    ...(fork?.values() ?? []),
  ]);
  const copies: Array<[string, Desc[]]> = [];
  const retained = fork
    ? undefined
    : new Set(nodes.filter(isEl).map((n) => n.listId));
  const nested = new Map<string, string>();
  const copyList = (list: readonly Desc[]): Desc[] =>
    mapRootRefs(
      list,
      (ref, n, slot) => {
        const src =
          safeKey(ref) && !TO.isSharedChildRootSlot(d, n.type, slot)
            ? readR(d.curValue.roots, ref)
            : undefined;
        if (!src) return undefined;
        let k = fork?.get(ref);
        if (!k) {
          k = TU.reserveRootKey(used, ref);
          fork?.set(ref, k);
          let kids = copyPolicies(d, copyList(src));
          if (!fork) {
            for (const h of sliceHooks(d)) kids = h.onCopyRoot?.(kids) ?? kids;
          }
          copies.push([k, kids]);
        }
        return k;
      },
      (copy) => {
        if (!retained || !isString(copy.listId) || retained.has(copy.listId)) {
          return copy;
        }
        const id = nested.get(copy.listId) ?? `list_${allocateElementId()}`;
        nested.set(copy.listId, id);
        return { ...copy, listId: id };
      }
    );
  const res = copyPolicies(d, copyList(nodes));
  for (const [k, kids] of copies) TO.createRoot(d, k, kids);
  return res;
};

const hasVoidAnc = (d: Draft, p: Path, r?: string) =>
  p.some((_, i) => isVoid(d, draftNode(d, p.slice(0, i + 1), r)));
const rawPtAt = (tx: Tx, pt: PtRoot, root: string | undefined, len: number) => {
  const r = root ?? pt.root;
  return [
    getTxDraft(tx),
    SC.resolveScopeTextPoint(tx, pt.path, pt.offset, r, len),
    SC.resolveScopeRoot(tx, r),
  ] as const;
};
/** Scope-aware point-based text insertion that maps `{ path, offset }` as one unit. */
export const textInsertAt = (
  tx: Tx,
  pt: PtRoot,
  text: string,
  root?: string
): void => {
  if (!text.length) return;
  const [d, p, r] = rawPtAt(tx, pt, root, 0);
  TI.spliceRawText(d, p, text, r);
};
/** Scope-aware point-based text deletion that maps `{ path, offset }` as one unit. */
export const textDeleteAt = (
  tx: Tx,
  pt: PtRoot,
  length: number,
  root?: string
): void => {
  if (length <= 0) return;
  const [d, p, r] = rawPtAt(tx, pt, root, length);
  TI.deleteRawText(d, p, length, r);
};
const insertTextAtSel = (d: Draft, input: string, opts?: SelAtRoot) => {
  let text = input;
  if (!text.length) return;
  const [t, stored, rawR] = [d.txHandle, d.curStoredMarks, opts?.root];
  const r = resolveTxTarget(d, rawR, opts?.at);
  if (r === TD.INVALID_ROOT) return;
  const sel = matchSel(d, rawR, r);
  let col: Pt | null = null;
  const range = isRangeLike(opts?.at) ? opts.at : !opts?.at && sel ? sel : null;
  if (range && isExp(range.anchor, range.focus)) {
    if (
      hasVoidAnc(d, range.anchor.path, r) ||
      hasVoidAnc(d, range.focus.path, r)
    ) {
      return;
    }
    col = TD.deleteExpandedTextRange(d, range.anchor, range.focus, r);
    if (!col) return;
  }
  if (isArr(opts?.at) && opts.at.length && hasVoidAnc(d, opts.at, r)) return;
  if (d.params.maxLength !== undefined) {
    text = text.slice(0, Math.max(0, d.params.maxLength - rootTextLen(d, r)));
    if (!text) return;
  }
  if (
    opts?.at === undefined &&
    d.curSel?.kind === 'node' &&
    normR(d.curSel.root ?? undefined) === r
  ) {
    if (
      d.curSel.paths.some((p) => {
        const n = draftNode(d, p, r);
        return isEl(n) && isVoid(d, n) && n.childRoots;
      })
    ) {
      return;
    }
    sliceReplace(t, {
      content: [
        { children: [{ text, ...stored }], type: TO.getDefaultBlockType(d) },
      ],
    });
    return;
  }
  const pt = col
    ? { offset: col.offset, path: col.path, root: r }
    : activeTextPt(
        d,
        opts?.at,
        r,
        rawR !== undefined || opts?.at !== undefined
      );
  if (pt) {
    if (hasVoidAnc(d, pt.path, pt.root)) return;
    const leaf = col ? draftNode(d, pt.path, pt.root) : null;
    const ins = TU.insertTextLeaf(
      t,
      pt,
      text,
      stored ?? (isTxt(leaf) ? TU.extractLeafMarks(leaf) : null),
      pt.root
    );
    if (!ins) return;
    if (stored !== null) d.curStoredMarks = null;
    if (!opts?.at && sel) collapseTo(d, ins.point, pt.root);
    if (ins.keepMarks) d.curStoredMarks = ins.keepMarks;
  } else if (opts?.at === undefined || (isArr(opts.at) && !opts.at.length)) {
    const leaf = { text, ...(stored && TU.extractLeafMarks(stored)) };
    if (stored) d.curStoredMarks = null;
    t.insertNodes([], 0, [{ children: [leaf], type: 'paragraph' }], r);
  }
};
/** Scope-aware free verb for text insertion (supports string + opts or positional `(path, offset, text)`). */
export const textInsert = (
  tx: Tx,
  textOrPath: string | Path,
  offsetOrOpts?: number | AnyAtRoot,
  text?: string,
  root?: string
): void => {
  if (!isString(textOrPath)) {
    if (isString(text) && text.length) {
      textInsertAt(
        tx,
        { offset: isNumber(offsetOrOpts) ? offsetOrOpts : 0, path: textOrPath },
        text,
        root
      );
    }
    return;
  }
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  const o = scopedOpts(tx, s, offsetOrOpts);
  if (isHidden(s, d, isObj(offsetOrOpts) && offsetOrOpts.at !== undefined)) {
    return;
  }
  if (
    !isIntercepted(
      d,
      textInsert,
      textOrPath,
      o,
      text,
      SC.resolveScopeRoot(tx, root)
    )
  ) {
    insertTextAtSel(d, textOrPath, o);
  }
};
const isTblType = (t: string) =>
  t === 'table_grid' || TABLE_BOUNDARY_TYPES.has(t);
const coversWhole = (d: Draft, a: Pt, f: Pt, r?: string) => {
  const nr = normR(r);
  if (TO.isSetContentRoot(d, nr)) return false;
  const kids = rootKids(d, nr);
  if (!kids.length || isVoid(d, kids[0])) return false;
  const [s, e] = orderPts(a, f);
  const [first, last] = [
    edgePt(d, ROOT_P, false, nr),
    edgePt(d, ROOT_P, true, nr),
  ];
  return Boolean(
    first &&
    last &&
    !pathCmp(s.path, first.path) &&
    !s.offset &&
    !pathCmp(e.path, last.path) &&
    e.offset >= last.offset
  );
};
const resetRootBlk = (d: Draft, count: number, type: string, r?: string) => {
  TO.removeNodes(d, ROOT_P, 0, count, r);
  TO.insertNodes(d, ROOT_P, 0, [emptyBlk(type)], r);
  collapseTo(d, { offset: 0, path: [0, 0] }, r);
};
const resetWholeRoot = (d: Draft, r?: string) => {
  const [nr, def] = [normR(r), TO.getDefaultBlockType(d)];
  const kids = rootKids(d, nr);
  if (
    kids.some((c) => isEl(c) && isTblType(c.type)) &&
    kids.every((c) => !nodeText(c).length)
  ) {
    resetRootBlk(d, kids.length, def, nr);
    return;
  }
  if (kids.length !== 1) return;
  const fp = rawChild(ROOT_P, 0);
  for (;;) {
    const top = getNode(d, fp, nr);
    if (
      !isEl(top) ||
      isVoid(d, top) ||
      isTblType(top.type) ||
      top.children.length !== 1 ||
      !isBlkEl(d, top.children[0])
    ) {
      break;
    }
    nodesUnwrap(d.txHandle, { at: [0], root: nr });
    if (getNode(d, fp, nr) === top) break;
  }
  const kept = getNode(d, fp, nr);
  if (isEl(kept) && !isVoid(d, kept) && !isTblType(kept.type)) {
    if (!nodeText(kept).length && kept.children.some(isEl)) {
      resetRootBlk(d, 1, def, nr);
      return;
    }
    if (isEmptyTxt(kept)) {
      const patch: Rec = kept.type !== def ? { type: def } : {};
      for (const k of keysOf(kept)) {
        if (k !== 'children' && k !== 'id' && k !== 'type') {
          patch[k] = undefined;
        }
      }
      if (keysOf(patch).length) TO.setNodeProps(d, fp, patch, nr);
    }
  }
  if (d.curSel === null) selectEdge(d, fp, nr, false);
};
const delAndCollapse = (
  d: Draft,
  { anchor: a, focus: f }: { anchor: Pt; focus: Pt },
  r?: string,
  unhang = true,
  adjEdge = true,
  alwaysSel = true,
  resetWhole?: boolean | 'ifChanged'
) => {
  const whole = Boolean(resetWhole && coversWhole(d, a, f, r));
  const [before, hadSel] = [d.recordedSteps.length, d.curSel !== null];
  const next = TD.deleteExpandedTextRange(d, a, f, r, unhang);
  const changed = d.recordedSteps.length !== before;
  if (next && (alwaysSel || (hadSel && d.curSel === null))) {
    let landed = next;
    if (adjEdge && changed && isExp(a, f) && next.path.length >= 2) {
      const nr = normR(r);
      const [s, e] = orderPts(a, f);
      const pp = rawParent(rawP(next.path));
      const p =
        !pathCmp(s.path.slice(0, -1), pp) && !pathCmp(e.path.slice(0, -1), pp)
          ? getNode(d, pp, nr)
          : null;
      const rem = isInline(d, p) && !isVoid(d, p) ? nodeText(p) : '';
      if (rem.length) {
        const [gp, idx] = parentIdx(pp);
        const aft = e.offset > s.offset && s.offset >= rem.length;
        const edge =
          (!s.offset && idx > 0) || aft ? edgePt(d, pp, aft, nr) : null;
        if (edge && !isExp(next, edge)) {
          const path = rawChild(gp, idx + (aft ? 1 : -1));
          const sib = getNode(d, path, nr);
          if (isTxt(sib)) landed = { offset: aft ? 0 : sib.text.length, path };
        }
      }
    }
    collapseTo(d, landed, r);
  }
  if (whole && (resetWhole === true || changed)) resetWholeRoot(d, r);
  return changed;
};
const delTextCmd = (d: Draft, o?: Rec, dir = false) => {
  const at = o?.at;
  const implicit = at === undefined;
  const r =
    dir && implicit
      ? normR(d.curSel?.kind === 'text' ? d.curSel.root : undefined)
      : resolveTxTarget(d, expRoot(o), at);
  if (
    r === TD.INVALID_ROOT ||
    (dir && o?.root !== undefined && normR(o.root as string) !== r)
  ) {
    return;
  }
  const range = implicit
    ? d.curSel?.kind === 'text'
      ? d.curSel
      : null
    : isRangeLike(at)
      ? at
      : null;
  if (range) {
    if (implicit && normR(range.root) !== r) return;
    if (isExp(range.anchor, range.focus)) {
      delAndCollapse(
        d,
        range,
        r,
        dir ? false : o?.hanging !== true,
        dir || implicit,
        dir || implicit,
        dir ? false : 'ifChanged'
      );
      return;
    }
    const dist = o?.distance;
    const oneChar =
      (isString(o?.unit) ? o.unit : 'character') === 'character' &&
      (!isNumber(dist) || !Number.isFinite(dist) || dist < 2);
    if (implicit && oneChar) {
      if (dir) {
        const blk = nodesBlock(d.txHandle, { at: range.anchor, root: r });
        if (blk && isVoid(d, blk[0])) {
          const bp = rawP(blk[1]);
          const [pp, idx] = parentIdx(bp);
          nodesRemove(d.txHandle, { at: bp, root: r });
          const pt =
            edgePt(d, bp, false, r) ??
            (idx > 0 ? edgePt(d, rawChild(pp, idx - 1), true, r) : null);
          if (pt) collapseTo(d, pt, r);
          return;
        }
        const adj = adjVoidBlk(d, range.anchor, r, o?.reverse !== false);
        if (adj) {
          collapseTo(d, adj, r);
          return;
        }
      }
      if (!range.anchor.offset && range.anchor.path.length >= 2) {
        const nr = normR(r);
        const lp = rawP(range.anchor.path);
        const leaf = getNode(d, lp, nr);
        const pp = rawParent(lp);
        const p = isTxt(leaf) && !leaf.text.length ? getNode(d, pp, nr) : null;
        if (
          isInline(d, p) &&
          !isVoid(d, p) &&
          !TS.isNonEditableElement(d, p.type) &&
          !nodeText(p).length
        ) {
          const next = TD.removeAndSettleInline(d, pp, undefined, r, true);
          if (next) collapseTo(d, next, r);
          return;
        }
      }
    }
    TD.deleteAtPoint(d, range.anchor, r, implicit, o);
  } else if (isPointLike(at)) {
    TD.deleteAtPoint(d, at, r, false, o);
  } else if (isArr(at)) {
    const pt = edgePt(d, rawP(at), o?.reverse !== false, r);
    if (pt) TD.deleteAtPoint(d, pt, r, false, o);
  }
};
/** Scope-aware free verb for text deletion (positional or options form). */
export const textDelete = (
  tx: Tx,
  pathOrOpts?: Path | Rec,
  offset?: number,
  length?: number,
  root?: string
): void => {
  if (isArr(pathOrOpts)) {
    textDeleteAt(
      tx,
      { offset: offset ?? 0, path: pathOrOpts },
      length ?? 0,
      root
    );
    return;
  }
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  const o = scopedOpts(tx, s, pathOrOpts);
  if (
    s?.isProjected &&
    !(isObj(pathOrOpts) && pathOrOpts.at !== undefined) &&
    !s.getViewSelection()
  ) {
    return;
  }
  if (
    !isIntercepted(
      d,
      textDelete,
      o,
      offset,
      length,
      SC.resolveScopeRoot(tx, root)
    )
  ) {
    delTextCmd(d, o);
  }
};
const dirDelete = (reverse: boolean) => {
  const fn = (
    tx: Tx,
    opts?: {
      readonly distance?: number;
      readonly root?: string;
      readonly unit?: 'character' | 'line' | 'word';
    }
  ) => {
    const [d, s] = [getTxDraft(tx), getTxScope(tx)];
    if (s?.isProjected) {
      const vs = s.getViewSelection();
      if (!vs) return;
      if (vs.kind === 'text') {
        const sr = opts?.root ?? vs.root;
        s.toRawTextPoint(vs.anchor.path, vs.anchor.offset, sr, 0);
        if (isExp(vs.anchor, vs.focus)) {
          s.toRawTextPoint(vs.focus.path, vs.focus.offset, sr, 0);
        }
      }
    }
    const o = s ? SC.resolveScopeOpts(tx, opts) : opts;
    if (!isIntercepted(d, fn, o)) delTextCmd(d, { ...o, reverse }, true);
  };
  return fn;
};
/** Deletes backward from the current selection or target in a transaction. */
export const textDeleteBackward =
  /*#__PURE__*/
  dirDelete(true);
/** Deletes forward from the current selection or target in a transaction. */
export const textDeleteForward =
  /*#__PURE__*/
  dirDelete(false);

const walkDraft = (
  d: Draft,
  at: Path | { readonly anchor: Pt; readonly focus: Pt },
  r?: string
) => {
  const kids = TI.getRawChildren(d, r);
  return NQ.walkNodeEntries(
    (p) => getNodeAt(kids, p),
    kids.length,
    (i) => kids[i],
    isArr(at) ? { scopePath: at } : { bounds: NQ.queryBounds(at) }
  );
};
const isMarkableVoid = (d: Draft, p: Path, r?: string) => {
  const parent = p.length >= 2 ? draftNode(d, p.slice(0, -1), r) : null;
  return Boolean(
    isEl(parent) && d.activeSchema.nodes.get(parent.type)?.markableVoid
  );
};
const canMark = (
  d: Draft,
  p: Path,
  r: string | undefined,
  patch: RO<Rec>,
  skipLock = false
) => {
  if (hasOwn(patch, 'authored')) return true;
  /** An element without marks may still have some from a file, which can go. */
  const removes = Object.values(patch).every((value) => value === undefined);
  const lock = (
    d.params.editor as
      | { readonly getPort?: <T>(port: unknown) => T | undefined }
      | undefined
  )?.getPort?.<{
    readonly isPathLocked: (path: Path, root?: string) => boolean;
  }>(LockPolicyPort);
  if (skipLock && lock?.isPathLocked(p, r)) return false;
  for (let i = p.length - 1; i > 0; i -= 1) {
    const el = draftNode(d, p.slice(0, i), r);
    if (!isEl(el)) continue;
    const def = d.activeSchema.nodes.get(el.type);
    if (
      def?.readOnly ||
      ((skipLock || !lock) && el.locked) ||
      (!removes &&
        ((i === p.length - 1 && def?.marks?.length === 0) ||
          (def?.void && !def.markableVoid)))
    ) {
      return false;
    }
  }
  return true;
};
const targetLeaves = (d: Draft, sel: Draft['curSel'], patch: RO<Rec>) => {
  const cells = selectedCells(sel, (p, r) => draftNode(d, p, r));
  const paths = cells ? cells.paths : sel?.kind === 'node' ? sel.paths : null;
  if (!paths) return null;
  const r =
    (cells ? cells.root : sel?.kind === 'node' ? sel.root : undefined) ??
    undefined;
  const seen = new Set<string>();
  const leaves: Array<readonly [Txt, Path]> = [];
  for (const at of paths) {
    for (const [n, p] of walkDraft(d, at, r)) {
      const k = p.join(',');
      if (!isTxt(n) || seen.has(k) || !canMark(d, p, r, patch, !cells)) {
        continue;
      }
      seen.add(k);
      leaves.push([n, p]);
    }
  }
  return { leaves, root: r };
};
const markLeaf = (
  d: Draft,
  p: Path,
  len: number,
  from: number,
  to: number,
  patch: RO<Rec>,
  r?: string
) => {
  let target = p;
  if (to < len) d.txHandle.splitLeaf(p, to, r);
  if (from > 0) {
    d.txHandle.splitLeaf(p, from, r);
    const [pp, idx] = TU.parentAndIndex(p);
    target = [...pp, idx + 1];
  }
  d.txHandle.setLeafMarks(target, patch, r);
  return target;
};
const applyRangeMark = (
  d: Draft,
  start: Pt,
  end: Pt,
  patch: RO<Rec>,
  r?: string,
  opts?: {
    backward?: boolean;
    match?: MatchFn;
    reselect?: boolean;
    respectAcceptsMarks?: boolean;
  }
) => {
  const selectRange = (s: Pt, e: Pt) => {
    if (opts?.reselect) {
      d.txHandle.setSelection(
        txtSel(opts.backward ? e : s, opts.backward ? s : e, r)
      );
    }
  };
  const allow = (n: Txt, p: Path) =>
    (!opts?.match || opts.match(n, p)) &&
    (!opts?.respectAcceptsMarks || canMark(d, p, r, patch));
  if (!pathCmp(start.path, end.path)) {
    const leaf = draftNode(d, start.path, r);
    if (!isTxt(leaf) || !allow(leaf, start.path)) return;
    const from = Math.max(0, Math.min(start.offset, leaf.text.length));
    const to = Math.max(from, Math.min(end.offset, leaf.text.length));
    if (!opts?.reselect && to <= from) return;
    const target = markLeaf(
      d,
      start.path,
      leaf.text.length,
      from,
      to,
      patch,
      r
    );
    selectRange(
      { offset: 0, path: target },
      { offset: to - from, path: target }
    );
    mergeLeaves(d, target.slice(0, -1), r);
    return;
  }
  const leaves: Path[] = [];
  for (const [n, p] of walkDraft(d, { anchor: start, focus: end }, r)) {
    if (!isTxt(n) || pathCmp(p, start.path) < 0) continue;
    if (pathCmp(p, end.path) > 0) break;
    if (allow(n, p)) leaves.push(p);
  }
  const touched: Path[] = [];
  let [ns, ne, split] = [start, end, false];
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const p = leaves[i];
    const leaf = draftNode(d, p, r);
    if (!isTxt(leaf)) continue;
    const [atS, atE, len] = [
      !pathCmp(p, start.path),
      !pathCmp(p, end.path),
      leaf.text.length,
    ];
    const from = atS ? Math.max(0, start.offset) : 0;
    const to = atE ? Math.min(end.offset, len) : len;
    if (
      (atE && end.offset <= 0) ||
      (atS && len > 0 && start.offset >= len) ||
      (to <= from && len > 0)
    ) {
      continue;
    }
    if (to < len || from > 0) split = true;
    const marked = markLeaf(d, p, len, from, to, patch, r);
    if (atS && from > 0) {
      ns = { offset: 0, path: marked };
      const depth = start.path.length - 1;
      if (
        ne.path.length > depth &&
        startsWith(ne.path, start.path.slice(0, depth)) &&
        ne.path[depth] >= start.path[depth]
      ) {
        const shifted = ne.path.slice();
        shifted[depth] += 1;
        ne = { offset: ne.offset, path: shifted };
      }
    }
    touched.push(marked);
  }
  if (split) selectRange(ns, ne);
  mergeParents(d, touched, r);
};
const guardMark = (tx: Tx, verb: (...a: any[]) => unknown, ...a: unknown[]) => {
  const d = getTxDraft(tx);
  return isHidden(getTxScope(tx), d) || isIntercepted(d, verb, ...a) ? null : d;
};
/** Adds a mark key and value to the active selection or stored marks in a transaction. */
export const marksAdd = (
  tx: Tx,
  keyOrMap: string | RO<Rec>,
  value: unknown = true
) => {
  const d = guardMark(tx, marksAdd, keyOrMap, value);
  if (!d) return;
  const patch: Rec = isString(keyOrMap)
    ? { [keyOrMap]: value }
    : { ...keyOrMap };
  const targeted = targetLeaves(d, d.curSel, patch);
  if (targeted) {
    patchEntries(d, targeted.leaves, patch, targeted.root);
    return;
  }
  const patchStored = (next: Rec, keepEmpty = false) => {
    for (const [k, v] of entriesOf(patch)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    d.txHandle.setStoredMarks(keysOf(next).length || keepEmpty ? next : null);
  };
  if (d.curSel?.kind !== 'text') {
    patchStored({ ...d.curStoredMarks });
    return;
  }
  const sel = d.curSel;
  const [s, e] = orderPts(sel.anchor, sel.focus);
  const sameP = !pathCmp(s.path, e.path);
  if (sameP && !canMark(d, s.path, sel.root, patch)) return;
  if (sameP && s.offset === e.offset) {
    if (isMarkableVoid(d, s.path, sel.root)) {
      d.txHandle.setLeafMarks(s.path, patch, sel.root);
      return;
    }
    const leaf = draftNode(d, s.path, sel.root);
    const marks = isTxt(leaf) ? TU.extractLeafMarks(leaf) : {};
    patchStored(
      d.curStoredMarks === null ? marks : { ...d.curStoredMarks },
      keysOf(marks).length > 0
    );
    return;
  }
  applyRangeMark(d, s, e, patch, sel.root, {
    backward: s !== sel.anchor,
    reselect: true,
    respectAcceptsMarks: true,
  });
};
/** Removes a mark key from the active selection or stored marks in a transaction. */
export const marksRemove = (tx: Tx, key: string) => {
  const d = guardMark(tx, marksRemove, key);
  if (d && (d.curSel || d.curStoredMarks)) marksAdd(tx, { [key]: undefined });
};
/** Replaces marks on a specific text leaf path in a transaction. */
export const marksSet = (tx: Tx, path: Path, marks: RO<Rec>, root?: string) => {
  const nr = SC.resolveScopeRoot(tx, root);
  TI.setRawLeafMarks(
    getTxDraft(tx),
    SC.resolveScopeLeafPath(tx, path, nr),
    marks,
    nr
  );
};
/** Sets stored marks to apply to subsequent text insertion in a transaction. */
export const marksSetStored = (tx: Tx, marks: RO<Rec> | null) =>
  getTxDraft(tx).txHandle.setStoredMarks(marks);
/** Toggles a mark on the active selection or stored marks. */
export const toggleMark = (tx: Tx, key: string, value: unknown = true) => {
  const d = guardMark(tx, toggleMark, key, value);
  if (!d) return;
  const sel = d.curSel;
  const patch = { [key]: value };
  const matches = (n: Rec) =>
    value === true ? Boolean(n[key]) : n[key] === value;
  const apply = (rm: boolean) =>
    rm ? marksRemove(tx, key) : marksAdd(tx, key, value);
  const targeted = targetLeaves(d, sel, patch);
  if (targeted) {
    const nonEmpty = targeted.leaves.filter(([l]) => l.text.length > 0);
    const leaves = nonEmpty.length ? nonEmpty : targeted.leaves;
    if (leaves.length) apply(leaves.every(([l]) => matches(l)));
    return;
  }
  if (sel?.kind !== 'text') {
    apply(d.curStoredMarks?.[key] === value);
    return;
  }
  const cmp = pathCmp(sel.anchor.path, sel.focus.path);
  if (!cmp && sel.anchor.offset === sel.focus.offset) {
    const leaf = draftNode(d, sel.anchor.path, sel.root);
    const base = isMarkableVoid(d, sel.anchor.path, sel.root)
      ? leaf
      : (d.curStoredMarks ?? leaf);
    apply(Boolean(base && matches(base)));
    return;
  }
  const [s, e] = orderPts(sel.anchor, sel.focus);
  let active: Desc | null = draftNode(d, s.path, sel.root);
  if (
    cmp &&
    isTxt(active) &&
    active.text.length &&
    (s.offset >= active.text.length || !canMark(d, s.path, sel.root, patch))
  ) {
    active =
      NQ.findFirstRangeLeaf(
        walkDraft(d, sel, sel.root),
        s,
        e,
        (_n, p) => pathCmp(p, s.path) > 0 && canMark(d, p, sel.root, patch)
      ) ?? active;
  }
  apply(Boolean(isTxt(active) && matches(active)));
};
const commitSel = (d: Draft, next: Sel | null) =>
  TI.isTxIntercepted(d) ? d.txHandle.setSelection(next) : setSelection(d, next);
const activeTextSel = (tx: Tx) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  return (s?.isProjected && !s.getViewSelection()) || d.curSel?.kind !== 'text'
    ? null
    : ([d, d.curSel] as const);
};
/** Collapses the current text selection to its start or end edge in a transaction. */
export const selectionCollapse = (
  tx: Tx,
  opts?: { readonly edge?: 'anchor' | 'end' | 'focus' | 'start' }
) => {
  const active = activeTextSel(tx);
  if (!active) return;
  const [d, sel] = active;
  const [s, e] = orderPts(sel.anchor, sel.focus);
  const edge = opts?.edge;
  const pt =
    edge === 'focus'
      ? sel.focus
      : edge === 'start'
        ? s
        : edge === 'end'
          ? e
          : sel.anchor;
  commitSel(d, txtSel(pt, pt, sel.root));
};
/** Moves the current selection by character, word, line, or offset in a transaction. */
export const selectionMove = (
  tx: Tx,
  opts?: {
    readonly distance?: number;
    readonly edge?: 'anchor' | 'focus';
    readonly reverse?: boolean;
    readonly unit?: 'character' | 'line' | 'offset' | 'word';
  }
) => {
  const active = activeTextSel(tx);
  if (!active) return;
  const [d, sel] = active;
  const [root, rev, steps, unit] = [
    sel.root,
    Boolean(opts?.reverse),
    Math.max(0, opts?.distance ?? 1),
    opts?.unit ?? 'character',
  ];
  if (
    unit === 'line' &&
    rev &&
    steps === 1 &&
    !opts?.edge &&
    !isExp(sel.anchor, sel.focus)
  ) {
    const prev = adjVoidBlk(d, sel.focus, root);
    if (prev) {
      collapseTo(d, prev, root);
      return;
    }
  }
  let crossed = false;
  const isSkipped = (el: El) => {
    const b = d.activeSchema.getElementBehavior(el.type);
    if (b.inline && b.void && !b.selectable) crossed = true;
    return (
      !b.selectable ||
      b.readOnly ||
      (!b.markableVoid && (TS.isNonEditableElement(d, el.type) || b.void))
    );
  };
  const movePt = (pt: Pt) =>
    NQ.stepTextPoint(pt, steps, rev, {
      advanceAcrossLeaves: unit !== 'offset',
      clampAtBoundary: true,
      enclosingBlock: (p) => enclBlk(d, rawP(p), root),
      findNextLeaf: (p) => {
        crossed = false;
        const adj = TD.findAdjacentTextLeaf(d, p, rev, root, isSkipped);
        return adj ? [adj[0], adj[1], crossed] : null;
      },
      getNode: (p) => docAt(d, p, root),
      stepOffset: (_t, off) => off + (rev ? -1 : 1),
    }) ?? pt;
  commitSel(
    d,
    txtSel(
      opts?.edge === 'focus' ? sel.anchor : movePt(sel.anchor),
      opts?.edge === 'anchor' ? sel.focus : movePt(sel.focus),
      root
    )
  );
};
/** Sets the active selection in a transaction. */
export const selectionSet = (
  tx: Tx,
  selection?:
    | Sel
    | Pt
    | Path
    | { readonly anchor: Pt; readonly focus: Pt; readonly root?: string }
    | null
) =>
  commitSel(
    getTxDraft(tx),
    SC.resolveScopeSelection(tx, (selection ?? null) as Sel | null)
  );
/** Sets a node selection targeting one or more paths in a transaction. */
export const selectionSetNodes = (
  tx: Tx,
  targets: readonly any[],
  opts?: RO<Rec>
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  const rawR = expRoot(opts);
  let r = s ? s.resolveRoot(rawR) : normR(rawR);
  const resItem = (item: unknown) => {
    if (item == null) return null;
    const mapped = s?.isProjected ? s.toRawAt(item, r) : item;
    const loc = mapped != null ? locPath(d, mapped, r) : null;
    if (!loc) return null;
    r ??= loc.root;
    return loc.path;
  };
  const paths = (targets ?? []).flatMap((item) => {
    const p = resItem(item);
    return p ? [p] : [];
  });
  commitSel(
    d,
    paths.length
      ? {
          anchorPath: resItem(opts?.anchor) ?? paths[0],
          focusPath: resItem(opts?.focus) ?? paths.at(-1),
          kind: 'node',
          mode: isString(opts?.mode) ? opts.mode : 'block',
          paths,
          ...optRoot(r),
        }
      : null
  );
};

/** Inserts child nodes at a concrete `(parentPath, index)` in a transaction. */
export const pathInsertChildren = (
  tx: Tx,
  parentPath: Path,
  index: number,
  nodes: readonly Desc[],
  root?: string
): void => tx.insertNodes(parentPath, index, nodes, root);
/** Inserts nodes at a target path, point, range, or current selection in a transaction. */
export const nodesInsert = (
  tx: Tx,
  nodes: Desc | readonly Desc[],
  opts?: AnyAtRoot & { readonly select?: boolean; readonly split?: unknown }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  let [input, o] = [nodes, opts];
  if (s) {
    if (s.isProjected && s.hasInsertProjection) {
      const next =
        opts?.at === undefined && !s.getViewSelection()
          ? {
              ...opts,
              at: [s.getViewChildren(s.resolveRoot(opts?.root)).length],
            }
          : opts;
      if (!isArr(next?.at) || next.at.length === 1) {
        input = prepInsert(s, nodes);
      }
      o = s.toRawOpts(next, true);
    } else {
      o = s.toRawOpts(opts, true);
      if (isHidden(s, d, opts?.at !== undefined)) return;
    }
  }
  if (isIntercepted(d, nodesInsert, input, o)) return;
  const [t, list] = [d.txHandle, asList(input)];
  const r = resolveTxTarget(d, o?.root, o?.at);
  if (r === TD.INVALID_ROOT || !list.length) return;
  const isPt = isPointLike(o?.at);
  const sel = matchSel(d, o?.root, r);
  const implicit = o?.at === undefined && sel !== null;
  const loc =
    o?.at !== undefined
      ? locPath(d, o.at, r)
      : sel
        ? { path: rawP(sel.anchor.path), root: r }
        : { path: rawChild(ROOT_P, rootKids(d, r).length), root: r };
  if (!loc?.path.length) return;
  const insertAt = (pp: RP, idx: number) => {
    if (o?.select) insertSelect(d, pp, idx, list, loc.root);
    else t.insertNodes(pp, idx, list, loc.root);
  };
  const hasBlk = list.some((n) => isBlk(d, n));
  const ptOff = isPt
    ? ((o?.at as Pt | undefined)?.offset ?? 0)
    : sel?.kind === 'text'
      ? sel.anchor.offset
      : 0;
  if ((isPt || implicit) && hasBlk && loc.path.length >= 2) {
    let [at, hoisted] = [loc.path, false];
    while (at.length > 1) {
      const pp = rawParent(at);
      const p = getNode(d, pp, loc.root);
      if (
        !isEl(p) ||
        (!p.children.some(isTxt) &&
          d.activeSchema.isBlockContent(p.type) &&
          allowsAll(d, p.type, list))
      ) {
        break;
      }
      [at, hoisted] = [pp, true];
    }
    const [pp, bIdx] = parentIdx(at);
    if (
      isPt &&
      at.length === loc.path.length - 1 &&
      isTxt(getNode(d, loc.path, loc.root)) &&
      canInsert(d, pp, list, loc.root)
    ) {
      t.splitNode(loc.path, ptOff, undefined, loc.root);
      insertAt(pp, bIdx + 1);
      return;
    }
    insertAt(pp, bIdx + (hoisted && ptOff ? 1 : 0));
    return;
  }
  if ((implicit || isPt) && !hasBlk && list.some((n) => isInline(d, n))) {
    const start: Pt | null = isPt
      ? { offset: ptOff, path: loc.path, ...optRoot(r) }
      : sel
        ? orderPts(sel.anchor, sel.focus)[0]
        : null;
    if (!start || !canInsert(d, rawParent(rawP(start.path)), list, r)) return;
    const pt =
      implicit && sel && isExp(sel.anchor, sel.focus)
        ? collapseRange(d, sel, r, beginSuggest(d))
        : start;
    if (pt) insertInlineAt(d, pt, list, r, { ...o, explicitPoint: isPt });
    return;
  }
  const [pp, idx] = parentIdx(loc.path);
  insertAt(pp, idx);
};
/** Merges the targeted node into its previous sibling in a transaction. */
export const nodesMerge = (
  tx: Tx,
  opts?: { readonly at?: Path; readonly root?: string }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  let o = opts;
  if (s) {
    if (s.isProjected) {
      if (
        (opts?.at !== undefined && !isArr(opts.at)) ||
        isHidden(s, d, opts?.at !== undefined)
      ) {
        return;
      }
      const vs = s.getViewSelection();
      const vat =
        opts?.at ??
        (vs?.kind === 'text' ? vs.anchor.path.slice(0, 1) : undefined);
      if (vat && !s.canJoinAt(vat, opts?.root)) return;
    }
    o = s.toRawOpts(opts);
  }
  if (isIntercepted(d, nodesMerge, o)) return;
  const r = resolveTxTarget(d, o?.root, o?.at);
  if (r === TD.INVALID_ROOT) return;
  const at = o?.at ?? matchSel(d, o?.root, r)?.anchor.path.slice(0, 1);
  if (at?.length && (at.at(-1) ?? 0) > 0) d.txHandle.joinNodes(at, r);
};
/** Moves targeted nodes to a destination path in a transaction. */
export const nodesMove = (
  tx: Tx,
  opts?: {
    readonly adjusted?: boolean;
    readonly at?: Path;
    readonly fromRoot?: string;
    readonly root?: string;
    readonly to?: Path;
    readonly toRoot?: string;
  }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  let o = opts;
  if (s && opts) {
    const root = s.resolveRoot(opts.root);
    const [fromRoot, toRoot] = [
      opts.fromRoot !== undefined ? s.resolveRoot(opts.fromRoot) : root,
      opts.toRoot !== undefined ? s.resolveRoot(opts.toRoot) : root,
    ];
    const [at, to] =
      opts.at && opts.to
        ? s.toRawMovePaths(opts.at, opts.to, fromRoot, toRoot)
        : [
            opts.at && s.toRawPath(opts.at, 'node', fromRoot),
            opts.to && s.toRawPath(opts.to, 'insert', toRoot),
          ];
    o = {
      ...opts,
      ...(at && { at }),
      fromRoot,
      root,
      ...(to && { to }),
      toRoot,
    };
  }
  if (isIntercepted(d, nodesMove, o) || !o?.at || !o?.to) return;
  const [fromR, toR, rawFrom, rawTo] = [
    normR(o.fromRoot ?? o.root),
    normR(o.toRoot ?? o.root),
    rawP(o.at),
    rawP(o.to),
  ];
  if (
    !getNode(d, rawFrom, fromR) ||
    (toR !== undefined && !readR(d.curValue.roots, toR)) ||
    (!opts?.adjusted && fromR === toR && startsWith(rawTo, rawFrom))
  ) {
    return;
  }
  let adjTo = rawTo;
  if (
    !opts?.adjusted &&
    fromR === toR &&
    rawFrom.length &&
    rawTo.length > rawFrom.length
  ) {
    const [fp, fi] = parentIdx(rawFrom);
    if (startsWith(rawTo, fp) && fi < rawTo[fp.length]) {
      const next = [...rawTo];
      next[fp.length] -= 1;
      adjTo = rawP(next);
    }
  }
  if (TI.isTxIntercepted(d)) d.txHandle.moveNode(rawFrom, adjTo, fromR, toR);
  else TO.moveNode(d, rawFrom, adjTo, fromR, toR);
};
/** Removes matching or targeted nodes in a transaction. */
export const nodesRemove = (
  tx: Tx,
  opts?: AnyAtRoot & {
    readonly match?: (node: any, path: Path) => boolean;
    readonly type?: unknown;
    readonly voids?: boolean;
  }
) => {
  const v = enterVerb(tx, nodesRemove, opts);
  if ('ret' in v) return;
  const { d, o, t } = v;
  const removeMany = (paths: readonly Path[], r?: string) => {
    const nr = normR(r);
    for (let i = paths.length - 1; i >= 0; i -= 1) {
      const p = rawP(paths[i]);
      if (!p.length || !getNode(d, p, r)) continue;
      const [pp, idx] = parentIdx(p);
      const prev = d.curSel;
      const hadSel =
        pp.length > 0 &&
        prev?.kind === 'text' &&
        normR(prev.root) === nr &&
        (isAnc(pp, prev.anchor.path) || isAnc(pp, prev.focus.path));
      t.removeNodes(pp, idx, 1, r);
      if (pp.length) mergeLeaves(d, pp, r);
      else if (!rootKids(d, r).length) {
        const fb = d.activeSchema.createDefaultChild('root');
        if (isEl(fb)) {
          t.insertNodes([], 0, [fb], r);
          selectBlkStart(d, rawChild(ROOT_P, 0), r);
        }
      }
      if (hadSel) {
        (d.pendingEmptyRepairForceSel ??= new Set()).add(
          `${nr ?? ''}:${pp.join(',')}`
        );
      }
    }
  };
  const ns = nodeSelAt(d, o?.at);
  if (ns) {
    removeMany(dedupePaths(ns.paths), normR(ns.root ?? o?.root));
    return;
  }
  if (o?.at === undefined && d.curSel?.kind === 'text') {
    const r = normR(d.curSel.root ?? o?.root);
    const blks = lowestBlks(t, d.curSel, r);
    if (blks.length) {
      removeMany(
        blks.map(([, p]) => p),
        r
      );
      return;
    }
  }
  const loc = nodeTarget(d, o?.at, normR(o?.root));
  if (loc?.path.length) removeMany([loc.path], loc.root);
};
/** Splits matching nodes at the target location or current selection in a transaction. */
export const nodesSplit = (
  tx: Tx,
  opts?: {
    readonly always?: boolean;
    readonly at?:
      | Path
      | Pt
      | Sel
      | { readonly anchor: Pt; readonly focus: Pt; readonly root?: string }
      | null;
    readonly match?: (node: any, path: Path) => boolean;
    readonly position?: number;
    readonly props?: RO<Rec>;
    readonly root?: string;
  }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  if (
    opts?.at !== undefined &&
    !isArr(opts.at) &&
    !isPointLike(opts.at) &&
    !isRangeLike(opts.at)
  ) {
    return;
  }
  let o = SC.resolveVerbOpts(tx, d, opts);
  if (o === SC.HIDDEN_VIEW_SEL) return;
  if (s?.isProjected && isArr(opts?.at) && isNumber(opts.position)) {
    const vn = getNodeAt(s.getViewChildren(s.resolveRoot(opts.root)), opts.at);
    o = isEl(vn)
      ? {
          ...o,
          at: s.toRawPath(opts.at, 'node', opts.root),
          position:
            s
              .toRawPath([...opts.at, opts.position], 'insert', opts.root)
              .at(-1) ?? opts.position,
        }
      : {
          ...o,
          ...(() => {
            const pt = s.toRawTextPoint(opts.at, opts.position, opts.root, 0);
            return { at: pt.path, position: pt.offset };
          })(),
        };
  }
  if (isIntercepted(d, nodesSplit, o)) return;
  const [t, at] = [d.txHandle, o?.at];
  const pt: PtRoot | null = isPointLike(at)
    ? at
    : isRangeLike(at)
      ? { ...at.anchor, ...optRoot(expRoot(at)) }
      : at === undefined && d.curSel?.kind === 'text'
        ? { ...d.curSel.anchor, ...optRoot(d.curSel.root) }
        : null;
  if (pt && pt.path.length >= 2) {
    const [r, rp] = [normR(o?.root ?? pt.root), rawP(pt.path)];
    const [bp, li] = parentIdx(rp);
    const leaf = getNode(d, rp, r);
    if (isTxt(leaf)) {
      if (pt.offset > 0 && pt.offset < leaf.text.length) {
        t.splitNode(rp, pt.offset, undefined, r);
        return;
      }
      const blk = getNode(d, bp, r);
      const count = isEl(blk) ? blk.children.length : 1;
      const trailEmpty =
        !pt.offset &&
        !leaf.text.length &&
        li > 0 &&
        li === count - 1 &&
        isEl(blk) &&
        isEl(blk.children[li - 1]);
      const pos = !pt.offset && !trailEmpty ? li : li + 1;
      splitOrEmptyBlk(t, bp, blk, pos, count, pos >= count, r);
      return;
    }
  }
  if (isArr(at)) t.splitNode(at as Path, o?.position ?? 0, o?.props, o?.root);
};
/** Replaces a targeted node with new node(s) in a transaction. */
export const nodesReplace = (
  tx: Tx,
  nodes: Desc | readonly Desc[],
  opts?: AnyAtRoot & { readonly foldIntoInsert?: boolean }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  const o = s ? s.toRawOpts(opts) : opts;
  if (isIntercepted(d, nodesReplace, nodes, o)) return;
  const loc = locPath(d, o?.at, normR(o?.root));
  if (!loc?.path.length) return;
  const [t, list] = [d.txHandle, asList(nodes)];
  const [pp, idx] = parentIdx(loc.path);
  const removed = getNode(d, loc.path, loc.root);
  if (
    removed &&
    d.params.ids &&
    !d.params.isSuggesting?.() &&
    canInsert(d, pp, list, loc.root) &&
    !TU.isUnknownPreserveSchema(d.activeSchema)
  ) {
    TO.pushRootStep(
      d,
      {
        index: idx,
        insert: TO.cloneInsertedNodes(d, list),
        kind: 'spliceChildren',
        path: pp,
        removed: [removed],
      },
      loc.root
    );
    if (o?.foldIntoInsert && list.length === 1) {
      const steps = d.recordedSteps;
      const repl = steps.at(-1);
      let i = steps.length - 2;
      while (i >= 0 && steps[i].kind === 'setSelection') i -= 1;
      const prior = steps[i];
      if (
        prior?.kind === 'spliceChildren' &&
        repl?.kind === 'spliceChildren' &&
        prior.root === repl.root &&
        !pathCmp(prior.path, pp) &&
        nodesEq(prior.insert[idx - prior.index], removed)
      ) {
        const insert = prior.insert.slice();
        insert[idx - prior.index] = repl.insert[0];
        steps[i] = { ...prior, insert };
        steps.pop();
      }
    }
    if (d.curValue.roots) {
      TO.collectExclusiveChildRoots(
        d,
        [removed],
        (d.removedChildRootCandidates ??= new Set())
      );
    }
  } else {
    t.removeNodes(pp, idx, 1, loc.root);
    t.insertNodes(pp, idx, list, loc.root);
  }
  if (pp.length) mergeLeaves(d, pp, loc.root);
};
/** Replaces all children of a targeted element node in a transaction. */
export const nodesReplaceChildren = (
  tx: Tx,
  nodes: readonly Desc[],
  opts?: {
    readonly at?: NodeLocation;
    readonly count?: number;
    readonly index?: number;
    readonly preserveKeys?: boolean;
    readonly root?: string;
  }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  const [t, startIdx] = [d.txHandle, opts?.index ?? 0];
  const clamp = (c: number | undefined, n: number) =>
    c !== undefined ? Math.min(Math.max(0, c), n) : n;
  const same = (
    pres: boolean | undefined,
    rem: number,
    list: readonly Desc[],
    getCur: (i: number) => Desc | undefined
  ) =>
    Boolean(
      pres && rem === list.length && list.every((n, i) => nodesEq(getCur(i), n))
    );
  const kept = (p: RP, r: string | undefined, prev: number, rem: number) =>
    Math.max(0, kidsAt(d, p, r).length - (prev - rem));
  if (!s?.isProjected) {
    const o = s ? s.toRawOpts(opts) : opts;
    if (isIntercepted(d, nodesReplaceChildren, nodes, o)) return;
    const loc = locPath(d, o?.at ?? [], normR(o?.root));
    if (!loc) return;
    const { path: at, root: r } = loc;
    const existing = kidsAt(d, at, r).length;
    const rem = clamp(o?.count, Math.max(0, existing - startIdx));
    if (
      same(
        o?.preserveKeys,
        rem,
        nodes,
        (i) => getNode(d, rawChild(at, startIdx + i), r) ?? undefined
      )
    ) {
      return;
    }
    if (rem > 0) t.removeNodes(at, startIdx, rem, r);
    if (nodes.length) {
      t.insertNodes(at, startIdx + kept(at, r, existing, rem), nodes, r);
    }
    return;
  }
  const isRootAt =
    opts?.at === undefined || (isArr(opts.at) && !opts.at.length);
  let [r, vp]: [string | undefined, Path] = [s.resolveRoot(opts?.root), []];
  let viewKids: readonly Desc[];
  if (isRootAt) {
    viewKids = s.getViewChildren(r);
  } else {
    const { at } = opts;
    if (isArr(at)) vp = at;
    else if (isObj(at) && isArr(at.path)) {
      [r, vp] = [
        s.resolveRoot(isString(at.root) ? at.root : opts.root),
        at.path as Path,
      ];
    } else {
      const rec = isObj(at) ? at : null;
      const hit = s.findViewEntry(
        rec && isString(rec.id) && !('children' in rec) ? rec.id : at,
        rec && isString(rec.root) ? rec.root : opts.root,
        true
      );
      if (!hit) {
        s.toRawAt(at, opts.root);
        return;
      }
      [vp, r] = [hit[1], hit[2]];
    }
    s.toRawPath(vp, 'node', r);
    const vn = getNodeAt(s.getViewChildren(r), vp);
    if (!isEl(vn)) return;
    viewKids = vn.children;
  }
  const [pp, initIdx] = parentIdx(s.toRawPath([...vp, startIdx], 'insert', r));
  const rem = clamp(opts?.count, Math.max(0, viewKids.length - startIdx));
  const prep =
    isRootAt && s.hasInsertProjection ? nodes.map(s.prepareInsertBlock) : nodes;
  if (same(opts?.preserveKeys, rem, prep, (i) => viewKids[startIdx + i])) {
    return;
  }
  const idxs = [
    ...new Set(
      Array.from(
        { length: rem },
        (_, k) => s.toRawPath([...vp, startIdx + k], 'node', r).at(-1) ?? 0
      )
    ),
  ].sort((a, b) => b - a);
  const [inter, existing] = [
    TI.isTxIntercepted(d, nodesReplaceChildren),
    kidsAt(d, pp, r).length,
  ];
  const apply = (
    index: number,
    count: number,
    ins: readonly Desc[],
    extra?: Rec
  ) =>
    inter
      ? nodesReplaceChildren(t, ins, {
          ...extra,
          at: pp,
          count,
          index,
          root: r,
        })
      : count
        ? t.removeNodes(pp, index, count, r)
        : t.insertNodes(pp, index, ins, r);
  if (
    inter &&
    (idxs.length <= 1 || idxs.every((ri, k) => !k || idxs[k - 1] - ri === 1))
  ) {
    apply(idxs.at(-1) ?? initIdx, idxs.length, prep, opts);
    return;
  }
  for (const ri of idxs) apply(ri, 1, []);
  if (prep.length) {
    apply(
      (idxs.at(-1) ?? initIdx) + kept(pp, r, existing, idxs.length),
      0,
      prep
    );
  }
};
/** Sets properties on targeted or matching nodes in a transaction. */
export const nodesSet = (tx: Tx, props: RO<Rec>, opts?: NodesSetOpts) => {
  const v = enterVerb(tx, nodesSet, opts, props);
  if ('ret' in v) return;
  const { d, o, t } = v;
  const nr = normR(o?.root);
  if (o?.type && o.at === undefined) {
    const cells = selectedCells(d.curSel, docGet(d));
    if (cells && (o.root === undefined || cells.root === nr)) {
      for (const at of cells.paths) {
        nodesSet(t, props, {
          at,
          match: (n, p) =>
            isEl(n) && n.type === o.type && (!o.match || o.match(n, p)),
          root: cells.root,
        });
      }
      return;
    }
  }
  if (o?.type && isRangeLike(o.at)) {
    for (const [, p] of nodesBlocks(t, { at: o.at, root: nr, type: o.type })) {
      t.setNodeProps(p, props, nr);
    }
    return;
  }
  if (o?.split === true && isRangeLike(o.at)) {
    const [s, e] = orderPts(o.at.anchor, o.at.focus);
    applyRangeMark(
      d,
      s,
      e,
      props,
      normR(o.root ?? expRoot(o.at) ?? expRoot(o.at.anchor)),
      { match: o.match }
    );
    return;
  }
  if (o?.match && o.at !== undefined) {
    let mr = normR(o.root ?? (isArr(o.at) ? undefined : expRoot(o.at)));
    const byKey = isString(o.at) || isNumber(o.at);
    const loc = byKey ? locPath(d, o.at, mr) : null;
    if (byKey && !loc) return;
    if (loc) mr = loc.root;
    patchEntries(
      d,
      [...nodesEntries(t, { at: loc?.path ?? o.at, match: o.match, root: mr })],
      props,
      mr
    );
    return;
  }
  const hit = o?.match ? wrapTarget(d, { match: o.match, root: nr }) : null;
  const loc = o?.match
    ? hit && { path: hit[0], root: hit[2] }
    : nodeTarget(d, o?.at, nr);
  if (!loc) return;
  const txt = isTxt(getNode(d, loc.path, loc.root));
  t.setNodeProps(loc.path, props, loc.root);
  if (txt && loc.path.length > 1) {
    mergeLeaves(d, loc.path.slice(0, -1), loc.root);
  }
};
/** Unsets named properties on targeted or matching nodes in a transaction. */
export const nodesUnset = (
  tx: Tx,
  keys: string | readonly string[],
  opts?: NodesSetOpts
) => {
  const d = getTxDraft(tx);
  if (
    !isHidden(getTxScope(tx), d, opts?.at !== undefined) &&
    (opts?.at !== undefined ||
      opts?.match !== undefined ||
      opts?.split === true ||
      (opts?.type && selectedCells(d.curSel, docGet(d))))
  ) {
    nodesSet(
      tx,
      Object.fromEntries(asList(keys).map((k) => [k, undefined])),
      opts
    );
  }
};
/** Unwraps matching wrapper elements around their children in a transaction. */
export const nodesUnwrap = (
  tx: Tx,
  opts?: Omit<WrapOpts, 'replace'>
): boolean => {
  if (opts?.at !== undefined && !isArr(opts.at)) return false;
  const v = enterVerb(tx, nodesUnwrap, opts);
  if ('ret' in v) return v.ret;
  const { d, o } = v;
  if (o?.split && !o.at) {
    const hit = wrapTarget(d, o);
    if (!hit) return false;
    const [at, target, r] = hit;
    if (!isEl(target) || (o.match && !o.match(target, at))) return false;
    const sel = matchSel(d, o.root, r);
    if (sel) {
      const [s, e] = orderPts(sel.anchor, sel.focus);
      const [si, ei] = [
        isAnc(at, s.path) ? s.path[at.length] : 0,
        isAnc(at, e.path) ? e.path[at.length] : target.children.length - 1,
      ];
      if (si > 0 || ei < target.children.length - 1) {
        const [bef, mid, aft] = [
          target.children.slice(0, si),
          target.children.slice(si, ei + 1),
          target.children.slice(ei + 1),
        ];
        const [pp, idx] = parentIdx(at);
        const bc = bef.length ? 1 : 0;
        const part = (kids: Desc[]) =>
          kids.length ? [{ ...clone(target), children: clone(kids) }] : [];
        spliceRemap(
          d,
          pp,
          idx,
          1,
          [...part(bef), ...clone(mid), ...part(aft)],
          r,
          (p) => isAnc(at, p),
          (p) => {
            const [ci, tail] = [p[at.length], p.slice(at.length + 1)];
            return ci < si
              ? [...pp, idx, ci, ...tail]
              : ci <= ei
                ? [...pp, idx + bc + ci - si, ...tail]
                : [...pp, idx + bc + mid.length, ci - ei - 1, ...tail];
          }
        );
        return true;
      }
    }
  }
  return replaceWrap(
    d,
    o,
    (target, at) =>
      isEl(target) && (!o?.match || o.match(target, at))
        ? clone(target.children)
        : null,
    isAnc,
    (at, pp, idx, p) => [...pp, idx + p[at.length], ...p.slice(at.length + 1)]
  );
};
/** Wraps matching nodes inside a new wrapper element in a transaction. */
export const nodesWrap = (tx: Tx, wrapper: El, opts?: WrapOpts): boolean => {
  if (opts?.at !== undefined && !isArr(opts.at)) return false;
  const v = enterVerb(tx, nodesWrap, opts, wrapper);
  if ('ret' in v) return v.ret;
  const { d, o, t } = v;
  const tr = !o?.at ? resolveTxTarget(d, o?.root, undefined) : TD.INVALID_ROOT;
  const getSel = () =>
    tr === TD.INVALID_ROOT ? null : matchSel(d, o?.root, tr);
  if (!o?.at && o?.split && d.activeSchema.isInline(wrapper.type)) {
    const r = tr as string | undefined;
    const selRange = () => {
      const sel = getSel();
      if (!sel || !isExp(sel.anchor, sel.focus)) return null;
      const [sp, ep] = orderPts(sel.anchor, sel.focus);
      const [sP, eP] = [rawP(sp.path), rawP(ep.path)];
      const bp = enclBlk(d, sP, r);
      return !pathCmp(bp, enclBlk(d, eP, r))
        ? { bp, ep, eP, sel, sp, sP }
        : null;
    };
    let range = selRange();
    if (!range) return false;
    if (o.replace) {
      const toUnwrap = [...nodesEntries(t, { at: range.sel, root: r })]
        .filter(([n]) => isEl(n) && n.type === wrapper.type)
        .map(([, ep]) => ep)
        .sort((a, b) => pathCmp(b, a));
      for (const p of toUnwrap) nodesUnwrap(t, { at: p, root: r });
      range = selRange();
      if (!range) return false;
    }
    const { bp, ep, eP, sp, sP } = range;
    const sameLeaf = pathEquals(sP, eP);
    const [pp, initFirst] = parentIdx(sP);
    if (
      !sameLeaf &&
      (sP.length !== bp.length + 1 || eP.length !== bp.length + 1)
    ) {
      return false;
    }
    const sLeaf = getNode(d, sP, r);
    const eLeaf = sameLeaf ? sLeaf : getNode(d, eP, r);
    if (!isTxt(sLeaf) || !isTxt(eLeaf)) return false;
    let [firstIdx, lastIdx] = [initFirst, eP.at(-1) ?? 0];
    const endSplit = ep.offset > 0 && ep.offset < eLeaf.text.length;
    if (endSplit) TO.splitLeaf(d, eP, ep.offset, r);
    else if (!ep.offset) lastIdx -= 1;
    const sLen = sameLeaf && endSplit ? ep.offset : sLeaf.text.length;
    if (sp.offset > 0 && sp.offset < sLen) {
      TO.splitLeaf(d, sP, sp.offset, r);
      firstIdx += 1;
      lastIdx += 1;
    } else if (!sameLeaf && sp.offset >= sLen && sLen > 0) firstIdx += 1;
    const pNode = firstIdx <= lastIdx ? getNode(d, pp, r) : null;
    const sliceKids = isEl(pNode)
      ? pNode.children.slice(firstIdx, lastIdx + 1)
      : [];
    if (!isEl(pNode) || !sliceKids.every(isTxt)) return false;
    const padL = !firstIdx || !isTxt(pNode.children[firstIdx - 1]);
    const repl: Desc[] = [
      ...(padL ? [{ text: '' }] : []),
      { ...clone(wrapper), children: clone(sliceKids) },
      ...(!isTxt(pNode.children[lastIdx + 1]) ? [{ text: '' }] : []),
    ];
    TO.removeNodes(d, pp, firstIdx, lastIdx - firstIdx + 1, r);
    TO.insertNodes(d, pp, firstIdx, repl, r);
    const wrappedP = rawChild(pp, firstIdx + (padL ? 1 : 0));
    const [ws, we] = [
      edgePt(d, wrappedP, false, r),
      edgePt(d, wrappedP, true, r),
    ];
    if (ws && we) setSelection(d, txtSel(ws, we, r));
    return true;
  }
  const sel = getSel();
  if (sel?.anchor.path.length && sel.focus.path.length) {
    const [sp, ep] = orderPts(sel.anchor, sel.focus);
    const [match, r] = [o?.match, tr as string | undefined];
    const [sr, er] = [rawP(sp.path), rawP(ep.path)];
    const [first, last] = [
      match ? matchAnc(d, sr, r, match)?.[0] : sr,
      match ? matchAnc(d, er, r, match)?.[0] : er,
    ];
    const depth = first && last ? TD.commonPathLength(first, last) : -1;
    const [si, ei] = first && last ? [first[depth], last[depth]] : [-1, -1];
    if (
      first &&
      last &&
      si >= 0 &&
      si < ei &&
      (!match || (depth === first.length - 1 && depth === last.length - 1))
    ) {
      const pp = SC.rawSlice(first, 0, depth);
      const span = kidsAt(d, pp, r).slice(si, ei + 1);
      if (
        match ||
        (span.length > 1 && (!depth || span.every((n) => isBlk(d, n))))
      ) {
        const wrapped = { ...clone(wrapper), children: clone(span) };
        if (!canInsert(d, pp, [wrapped], r)) return false;
        spliceRemap(
          d,
          pp,
          si,
          ei - si + 1,
          [wrapped],
          r,
          (p) =>
            startsWith(p, pp) &&
            p.length > pp.length &&
            p[pp.length] >= si &&
            p[pp.length] <= ei,
          (p) => [...pp, si, p[pp.length] - si, ...p.slice(pp.length + 1)]
        );
        return true;
      }
    }
  }
  return replaceWrap(
    d,
    o,
    (target) => [{ ...clone(wrapper), children: [clone(target)] }],
    (at, p) => startsWith(p, at),
    (at, _pp, _idx, p) => [...at, 0, ...p.slice(at.length)]
  );
};
/** Exits the current block container by inserting a sibling block in a transaction. */
export const breakExit = (
  tx: Tx,
  opts?: SelAtRoot & {
    readonly before?: boolean;
    readonly defaultType?: string;
    readonly match?: MatchFn<El>;
  }
): boolean => {
  const v = enterVerb(tx, breakExit, opts);
  if ('ret' in v) return v.ret;
  const { d, o, t } = v;
  const [at, ns] = [o?.at, nodeSelAt(d, o?.at)];
  let [startP, r]: [RP | null, string | undefined] = [null, normR(o?.root)];
  if (isArr(at)) {
    [r, startP] = [r ?? TS.getSelectionRoot(d, d.curSel), rawP(at)];
  } else if (ns?.paths.length) {
    [r, startP] = [r ?? TS.getSelectionRoot(d, ns as Sel), rawP(ns.paths[0])];
  } else {
    const pt = activeTextPt(d, at, o?.root);
    if (pt) ({ path: startP, root: r } = pt);
  }
  if (!startP?.length) return false;
  const [def, s] = [
    o?.defaultType ?? TO.getDefaultBlockType(d),
    d.activeSchema,
  ];
  const leafBlk = isBlk(d, getNode(d, startP, r))
    ? startP
    : enclBlk(d, startP, r);
  const statusOf = (p: RP): 0 | 1 | 2 => {
    if (p.length <= 1) {
      return !isMain(r)
        ? 0
        : !allows(d, 'root', def)
          ? 1
          : isNumber(s.rootMax) && rootKids(d, r).length >= s.rootMax
            ? 2
            : 0;
    }
    const par = getNode(d, rawParent(p), r);
    if (!isEl(par) || !allows(d, par.type, def)) return 1;
    const max = (s.element(par.type) as { contentMax?: number } | undefined)
      ?.contentMax;
    return isNumber(max) && par.children.length >= max ? 2 : 0;
  };
  const matchFn = PU.isFunction(o?.match) ? o.match : null;
  let exited: RP | null = null;
  for (
    let i =
      matchFn || leafBlk.length <= 1 ? leafBlk.length : leafBlk.length - 1;
    i >= 1;
    i -= 1
  ) {
    const cand = SC.rawSlice(leafBlk, 0, i);
    if (matchFn) {
      const n = getNode(d, cand, r);
      if (!isEl(n) || !matchFn(n, cand)) continue;
    }
    const st = statusOf(cand);
    if (!st) {
      exited = cand;
      break;
    }
    if (!matchFn && st === 2) return false;
  }
  if (!exited || !getNode(d, exited, r)) return false;
  const [pp, idx] = parentIdx(exited);
  const insIdx = o?.before ? idx : idx + 1;
  t.insertNodes(pp, insIdx, [emptyBlk(def)], r);
  selectBlkStart(d, rawChild(pp, insIdx), r);
  return true;
};
/** Inserts a block break (splits the current block) in a transaction. */
export const breakInsert = (
  tx: Tx,
  opts?: SelAtRoot & {
    readonly splitReset?: { readonly unset?: readonly string[] };
  }
) => {
  const v = enterVerb(tx, breakInsert, opts);
  if ('ret' in v) return;
  const { d, o, t } = v;
  const pt = activeTextPt(d, o?.at, o?.root);
  if (!pt) return;
  const [r, sel] = [
    pt.root,
    !o?.at && d.curSel?.kind === 'text' ? d.curSel : null,
  ];
  const crosses = Boolean(
    sel && pathCmp(sel.anchor.path.slice(0, -1), sel.focus.path.slice(0, -1))
  );
  let sp: { offset: number; path: RP } = pt;
  if (sel && isExp(sel.anchor, sel.focus)) {
    const col = TD.deleteExpandedTextRange(d, sel.anchor, sel.focus, sel.root);
    if (!col) return;
    sp = { offset: col.offset, path: rawP(col.path) };
  }
  const bp = sp.path.length ? enclBlk(d, sp.path, r) : rawChild(ROOT_P, 0);
  const nextBp = rawChild(rawParent(bp), (bp.at(-1) ?? 0) + 1);
  const [owner, s] = [getNode(d, bp, r), d.activeSchema];
  if (isVoid(d, owner)) {
    breakExit(t, { at: bp, root: r });
    return;
  }
  const exit = isEl(owner) && s.nodes.get(owner.type)?.isolating;
  if (sp.path.length > bp.length + 1) {
    const leaf = getNode(d, sp.path, r);
    if (isTxt(leaf) && sp.offset > 0 && sp.offset < leaf.text.length) {
      t.splitLeaf(sp.path, sp.offset, r);
      for (let cur = sp.path; cur.length > bp.length;) {
        const [pp, idx] = parentIdx(cur);
        t.splitNode(pp, idx + 1, undefined, r);
        cur = pp;
      }
    } else {
      const before = isTxt(leaf) && !sp.offset;
      splitOrEmptyBlk(
        t,
        bp,
        owner,
        (sp.path[bp.length] ?? 0) + (before ? 0 : 1),
        isEl(owner) ? owner.children.length : 0,
        !before,
        r
      );
    }
  } else t.splitNode(sp.path, sp.offset, undefined, r);
  const task = getNode(d, bp, r);
  const resetTask =
    isEl(task) && task.listType === 'task' && task.checked === true;
  if (resetTask || o?.splitReset) {
    const tail = getNode(d, nextBp, r);
    const at =
      !crosses &&
      !sp.offset &&
      isEl(tail) &&
      tail.children.some((c) => isEl(c) || c.text.length > 0) &&
      sp.path.slice(bp.length).every((i) => !i)
        ? bp
        : nextBp;
    if (resetTask) t.setNodeProps(at, { checked: false }, r);
    if (o?.splitReset) {
      blocksReset(t, { at, root: r, unset: o.splitReset.unset });
    }
  }
  if (exit) {
    const next = getNode(d, nextBp, r);
    const parent = bp.length > 1 ? getNode(d, rawParent(bp), r) : null;
    const type = isEl(parent)
      ? s.nodes.get(parent.type)?.defaultChild
      : s.rootConstraint?.remainderDefault?.type;
    if (isEl(next)) {
      nodesReplace(
        t,
        { children: next.children, type: type ?? 'paragraph' },
        { at: nextBp, root: r }
      );
    }
  }
  selectBlkStart(d, nextBp, r);
};
/** Duplicates the targeted or selected blocks within a transaction. */
export const blocksDuplicate = (
  tx: Tx,
  opts?: AtRoot & {
    readonly select?: boolean;
    readonly to?: Path;
    readonly [key: string]: unknown;
  }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  let o = opts;
  if (s) {
    if (isHidden(s, d, opts?.at !== undefined)) return false;
    const vs = s.isProjected ? s.getViewSelection() : null;
    const range = s.isProjected
      ? opts?.at === undefined && vs?.kind === 'text'
        ? vs
        : isRangeLike(opts?.at)
          ? opts.at
          : null
      : null;
    const scopedAt = range?.anchor.path.length
      ? s.toRawPath(
          [range.anchor.path[0]],
          'node',
          s.resolveRoot(opts?.root ?? (range === vs ? vs.root : expRoot(range)))
        )
      : null;
    o = s.toRawOpts(opts);
    if (scopedAt) o = { ...o, at: scopedAt };
  }
  const hit = TI.runVerbInterceptor(d, blocksDuplicate, [d.txHandle, o]);
  if (hit !== TI.NOT_INTERCEPTED) return hit as Path | false;
  const [t, src] = [d.txHandle, o?.at ?? d.curSel];
  let r = normR(o?.root ?? expRoot(src));
  const ns = nodeSelAt(d, src);
  let targetPaths: readonly Path[] = [];
  if (ns?.paths.length) ({ paths: targetPaths } = ns);
  else if (isArr(src)) targetPaths = src.length ? [src] : [];
  else if (isString(src)) {
    const found = locPath(d, src, o?.root);
    if (found?.path.length) [targetPaths, r] = [[found.path], found.root];
  } else if (isObj(src)) {
    const rec = src as { anchor?: { path?: Path }; path?: Path };
    if (rec.path?.length) targetPaths = [rec.path.slice()];
    else if (rec.anchor?.path?.length) targetPaths = [[rec.anchor.path[0]]];
  }
  const deduped = dedupePaths(targetPaths);
  if (s?.isProjected) {
    for (const p of deduped) s.assertSubtreeFullyVisible(rawP(p), r);
  }
  const nodesToDup = deduped.flatMap((p) => {
    const n = docAt(d, p, r);
    return n ? [n] : [];
  });
  const lastP = deduped.at(-1);
  if (!nodesToDup.length || !lastP) return false;
  const parentPath = (o?.to ?? lastP).slice(0, -1);
  const index = o?.to?.at(-1) ?? (lastP.at(-1) ?? 0) + 1;
  const editor = d.params.editor as Editor | undefined;
  const hooks = editor ? sliceHooks(d) : [];
  const ctx = editor
    ? { editor, nodes: nodesToDup, parentPath, root: r, tx: t }
    : null;
  if (ctx) {
    for (const h of hooks) {
      const res = h.beforeDuplicate?.(ctx);
      if (res !== undefined) return res;
    }
  }
  const cloned = copyWithRoots(d, nodesToDup);
  t.insertNodes(parentPath, index, cloned, r);
  if (ctx) {
    const ins = cloned.map(
      (_, i) => docAt(d, [...parentPath, index + i], r) ?? cloned[i]
    );
    for (const h of hooks) h.afterDuplicate?.({ ...ctx, cloned: ins, index });
  }
  const insP = rawP([...parentPath, index]);
  if (o?.select) selectEdge(d, insP, r, false);
  return insP;
};
/** Inserts one or more blocks into a transaction. */
export const blocksInsert = (
  tx: Tx,
  nodes: Desc | readonly Desc[],
  opts?: AtRoot & {
    readonly after?: AtLoc;
    readonly before?: AtLoc;
    readonly replaceEmpty?: boolean;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }
) => {
  const [d, s] = [getTxDraft(tx), getTxScope(tx)];
  let [input, o] = [nodes, opts];
  if (s) {
    if (s.isProjected && s.hasInsertProjection) input = prepInsert(s, nodes);
    o = s.toRawOpts(opts, true);
    if (
      isHidden(
        s,
        d,
        opts?.after !== undefined ||
          opts?.before !== undefined ||
          opts?.at !== undefined
      )
    ) {
      return false;
    }
  }
  const hit = TI.runVerbInterceptor(d, blocksInsert, [d.txHandle, input, o]);
  if (hit !== TI.NOT_INTERCEPTED) return hit as Path | false;
  const [t, sc, list] = [d.txHandle, d.activeSchema, asList(input)];
  if (!list.length) return false;
  const ref = o?.after ?? o?.before ?? o?.at;
  const resR = resolveTxTarget(
    d,
    o?.root ??
      (isArr(ref) && d.curSel?.kind === 'text' && o?.at === undefined
        ? d.curSel.root
        : undefined),
    ref
  );
  if (resR === TD.INVALID_ROOT) return false;
  const loc = ref === undefined ? undefined : locPath(d, ref, resR);
  if (ref !== undefined && !loc) return false;
  const r = loc?.root ?? resR;
  if (isRangeLike(ref) && !docAt(d, ref.focus.path, r)) return false;
  const implicit = ref === undefined && matchSel(d, o?.root, r);
  let p = loc?.path ?? (implicit ? rawP(implicit.anchor.path) : undefined);
  if (p && o?.at === undefined) {
    const n = getNode(d, p, r);
    if (!n) return false;
    if (isTxt(n)) p = rawParent(p);
  }
  const [pp, cur, cand] = [
    p ? rawParent(p) : undefined,
    p ? getNode(d, p, r) : null,
    list[0],
  ];
  const empty = isEmptyTxt(cur);
  const after = o?.before === undefined && o?.at === undefined;
  const replace = after && (o?.replaceEmpty ?? Boolean(implicit));
  if (
    p &&
    empty &&
    list.length === 1 &&
    isEl(cand) &&
    cur.type === cand.type &&
    cur.listType === cand.listType &&
    replace &&
    o?.reuse !== false &&
    o?.replaceEmpty === true &&
    !sc.isVoid(cur)
  ) {
    const { children: _c, type: _t, ...props } = cand;
    if (keysOf(props).length) t.setNodeProps(p, props, r);
    if (o.select) selectEdge(d, p, r, false);
    return p;
  }
  const repEmpty = Boolean(
    replace &&
    empty &&
    cur.type === 'paragraph' &&
    (!cur.listType || o?.reuse !== false)
  );
  const idx = p
    ? (p.at(-1) ?? 0) + (after && !repEmpty ? 1 : 0)
    : rootKids(d, r).length;
  if (pp?.length) {
    const parent = getNode(d, pp, r);
    if (!isEl(parent) || !sc.canPlace(list, { parent, replace: repEmpty })) {
      return false;
    }
  }
  const safeP = pp ?? ROOT_P;
  const hadSel = Boolean(
    repEmpty &&
    d.curSel?.kind === 'text' &&
    d.curSel.anchor.path.length > 0 &&
    !pathCmp(d.curSel.anchor.path.slice(0, safeP.length + 1), [...safeP, idx])
  );
  if (repEmpty) t.removeNodes(safeP, idx, 1, r);
  t.insertNodes(safeP, idx, list, r);
  const insP = rawChild(safeP, idx);
  if (o?.select || hadSel) selectEdge(d, insP, r, false);
  return insP;
};
/** Resets targeted blocks to the default paragraph type in a transaction. */
export const blocksReset = (
  tx: Tx,
  opts?: {
    readonly at?: unknown;
    readonly root?: string;
    readonly unset?: string | readonly string[];
  }
) => {
  const v = enterVerb(tx, blocksReset, opts);
  if ('ret' in v) return v.ret;
  const { d, o, t } = v;
  let [r, at] = [normR(o?.root ?? expRoot(o?.at) ?? expRoot(d.curSel)), o?.at];
  const ns = nodeSelAt(d, at);
  let matched: Array<readonly [El, Path]>;
  if (ns && (at !== undefined || ns.paths.length)) {
    const seen = new Set<string>();
    matched = ns.paths.flatMap((p) =>
      lowestBlks(t, p, r).filter(([, bp]) => {
        const k = bp.join(',');
        return !seen.has(k) && Boolean(seen.add(k));
      })
    );
  } else {
    if (isString(at) || isNumber(at)) {
      const loc = locPath(d, at, r);
      if (!loc) return false;
      ({ path: at, root: r } = loc);
    }
    matched = lowestBlks(t, at, r);
  }
  if (!matched.length) return false;
  const def = TO.getDefaultBlockType(d);
  const unsetKeys =
    o?.unset === undefined ? [] : asList(o.unset).filter(isString);
  const items = matched.map(([node, p]) => {
    const idx = p.at(-1);
    const parent = p.length > 1 ? docAt(d, p.slice(0, -1), r) : null;
    const slot =
      idx === undefined
        ? undefined
        : p.length === 1
          ? d.activeSchema.rootConstraint?.prefix[idx]
          : isEl(parent)
            ? d.activeSchema.nodes.get(parent.type)?.contentPrefix?.[idx]
            : undefined;
    return [node, p, parent, slot] as const;
  });
  if (
    items.some(
      ([, p, parent, slot]) =>
        !slot && p.length > 1 && isEl(parent) && !allows(d, parent.type, def)
    )
  ) {
    return false;
  }
  for (const [node, p, , slot] of items) {
    const targetType = slot ? slot.type : def;
    const patch: Rec = node.type !== targetType ? { type: targetType } : {};
    if (slot) {
      for (const [pk, pv] of entriesOf(slot.properties)) {
        if ((node as Rec)[pk] !== pv) patch[pk] = pv;
      }
    }
    for (const k of unsetKeys) {
      if (
        k !== 'type' &&
        k !== 'children' &&
        !(slot && hasOwn(slot.properties, k)) &&
        hasOwn(node, k)
      ) {
        patch[k] = undefined;
      }
    }
    if (keysOf(patch).length) t.setNodeProps(p, patch, r);
  }
  return true;
};
/** Sets block properties or block type on targeted blocks in a transaction. */
export const blocksSet = (
  tx: Tx,
  props: RO<Rec>,
  opts?: AtRoot & { readonly match?: MatchFn }
) => {
  const v = enterVerb(tx, blocksSet, opts, props);
  if ('ret' in v) return v.ret;
  const { d, o, t } = v;
  const [r, at] = [normR(o?.root ?? expRoot(d.curSel)), o?.at];
  const direct = isArr(at)
    ? at
    : isString(at)
      ? nodesGet(t, at, r)?.[1]
      : undefined;
  if (direct) {
    const n = o?.match ? docAt(d, direct, r) : true;
    if (!n || (o?.match && !o.match(n as Desc, direct))) return false;
    t.setNodeProps(direct, props, r);
    return true;
  }
  const sel =
    isRangeLike(at) || (isObj(at) && (at as Sel).kind === 'node')
      ? (at as Sel)
      : d.curSel;
  const targets =
    sel?.kind === 'node'
      ? sel.paths
      : isRangeLike(sel)
        ? lowestBlks(t, sel, r, o?.match).map(([, p]) => p)
        : [];
  if (!targets.length) return false;
  for (const p of targets) t.setNodeProps(p, props, r);
  return true;
};

const collapseRange = (
  d: Draft,
  sel: TextRange,
  r: string | undefined,
  proposing: boolean
) => {
  if (!proposing) {
    return TD.deleteExpandedTextRange(d, sel.anchor, sel.focus, r);
  }
  sliceDelete(d.txHandle, { at: { ...sel, kind: 'text', root: r } });
  const col = d.txHandle.selection();
  return col?.kind === 'text' ? col.anchor : null;
};
/** Deletes the active or targeted selection slice in a transaction. */
export const sliceDelete = (tx: Tx, opts?: Rec) => {
  const v = enterVerb(tx, sliceDelete, opts);
  if ('ret' in v) return;
  const { d, o, t } = v;
  const sel = (o?.at as Sel | undefined) ?? d.curSel;
  if (!sel) return;
  if (sel.kind === 'text' || isRangeLike(sel)) {
    const ts = sel as TextRange;
    delAndCollapse(
      d,
      ts,
      normR(expRoot(ts) ?? trySelectionRoot(ts)),
      true,
      true,
      true,
      true
    );
  } else if (sel.kind === 'node') {
    rmPaths(d, dedupePaths(sel.paths), expRoot(sel));
    t.setSelection(null);
  }
};
/** Replaces the active or targeted selection with a content slice in a transaction. */
export const sliceReplace = (tx: Tx, slice: any, opts?: Rec): boolean => {
  const v = enterVerb(tx, sliceReplace, opts, slice);
  if ('ret' in v) return v.ret;
  const { d, o, t } = v;
  if (!isObj(slice)) return false;
  let rawNodes: readonly Desc[] = isArr(slice.content)
    ? slice.content
    : isArr(slice.fragment)
      ? slice.fragment
      : [];
  const rawAt = o?.at;
  const ptAt =
    isPointLike(rawAt) && !('anchor' in rawAt) && !('kind' in rawAt)
      ? { offset: rawAt.offset, path: rawAt.path }
      : null;
  const targetSel: Sel | null | undefined = ptAt
    ? txtSel(ptAt, ptAt, expRoot(rawAt))
    : ((rawAt as Sel | undefined) ?? d.curSel);
  const selRoot =
    expRoot(o) ??
    expRoot(targetSel) ??
    (targetSel && 'anchor' in targetSel
      ? expRoot(targetSel.anchor)
      : undefined);
  const hooks = sliceHooks(d);
  if (d.params.maxLength !== undefined) {
    const rel =
      targetSel?.kind === 'node'
        ? dedupePaths(targetSel.paths).reduce(
            (n, p) => n + textString(t, p, selRoot).length,
            0
          )
        : targetSel?.kind === 'text'
          ? textString(t, targetSel, selRoot).length
          : 0;
    let rem = Math.max(0, d.params.maxLength - rootTextLen(d, selRoot) + rel);
    const trim = (n: Desc): Desc[] => {
      if (isTxt(n)) {
        const text = n.text.slice(0, rem);
        rem -= text.length;
        return text === n.text ? [n] : text ? [{ ...n, text }] : [];
      }
      if (!rem && nodeText(n).length) return [];
      const children = n.children.flatMap(trim);
      return children.length || !n.children.length ? [{ ...n, children }] : [];
    };
    const pairs: Array<readonly [Desc, readonly Desc[]]> = [];
    rawNodes = rawNodes.flatMap((n) => {
      const kept = trim(n);
      if (hooks.length) pairs.push([n, kept]);
      return kept;
    });
    for (const h of hooks) {
      rawNodes = h.onMaxLengthTrim?.(pairs, rawNodes) ?? rawNodes;
    }
    if (!rawNodes.length) return false;
  }
  const origCount = isArr(slice.content)
    ? slice.content.length
    : rawNodes.length;
  if (
    isNumber(slice.openStart) &&
    slice.openStart > 1 &&
    rawNodes.length === 1 &&
    isEl(rawNodes[0]) &&
    rawNodes[0].type === 'blockquote' &&
    rawNodes[0].children.some((n) => isEl(n) && n.listType)
  ) {
    rawNodes = rawNodes[0].children;
  }
  const rootKeyMap = new Map<string, string>();
  const rewrite = (list: readonly Desc[]) =>
    copyPolicies(
      d,
      rootKeyMap.size
        ? mapRootRefs(clone(list), (ref) => rootKeyMap.get(ref))
        : clone(list as Desc[])
    );
  if (isObj(slice.roots)) {
    const sliceRoots = slice.roots;
    const listSlice =
      isArr(slice.content) &&
      slice.content.some((n: Desc) => isEl(n) && n.listType);
    const shared = new Set<string>();
    TU.visitAllRootRefs(rawNodes, sliceRoots, (ref, n, slot) => {
      if (TO.isSharedChildRootSlot(d, n.type, slot)) shared.add(ref);
    });
    const used = new Set(keysOf(d.curValue.roots ?? {}));
    const reserved = new Set(keysOf(sliceRoots));
    const toCreate: Array<readonly [string, readonly Desc[]]> = [];
    for (const [k, rn] of entriesOf(sliceRoots)) {
      if (!safeKey(k) || !isArr(rn)) continue;
      if ((!listSlice || shared.has(k)) && !used.has(k)) {
        used.add(k);
        toCreate.push([k, rn]);
      } else if (!shared.has(k)) {
        const prefix = listSlice
          ? `${k}:copy`
          : hooks.reduce<string | undefined>(
              (p, h) => p ?? h.rootKeyPrefix?.(k, rn, allocateElementId),
              undefined
            );
        const fresh = TU.reserveRootKey(
          used,
          prefix ?? k,
          listSlice ? 1 : 2,
          reserved
        );
        rootKeyMap.set(k, fresh);
        toCreate.push([fresh, rn]);
      }
    }
    for (const [k, rn] of toCreate) rootsCreate(t, k, rewrite(rn));
  }
  if (!rawNodes.length) return false;
  const nodes = coalesceLeaves(rewrite(rawNodes));
  const proposing = beginSuggest(d);
  const s = d.activeSchema;
  if (targetSel?.kind === 'grid') {
    for (const h of facetOf(d, gridReplaceFacet)) {
      if (h(t, d, targetSel, nodes, selRoot, coalesceLeaves)) return true;
    }
  }
  if (targetSel?.kind === 'node' && targetSel.paths.length) {
    const deduped = dedupePaths(targetSel.paths);
    if (!deduped.length) return false;
    const firstP = rawP(deduped[0]);
    const pp = rawParent(firstP);
    const dest = getNode(d, firstP, selRoot);
    const first = nodes[0];
    let ins: readonly Desc[] = nodes;
    if (isEl(dest) && isEl(first) && first.listType) {
      if (slice.openStart && nodes.length === 1 && !nodeText(dest)) {
        ins = [{ ...dest, children: first.children }];
      } else if (dest.listType === first.listType) {
        const join = (n: Desc): Desc => {
          if (!isEl(n)) return n;
          const out: El & { listId?: unknown } = {
            ...n,
            children: n.children.map(join),
          };
          if (n.listType && n.listId === first.listId) {
            if (dest.listId !== undefined) out.listId = dest.listId;
            else delete out.listId;
          }
          return out;
        };
        ins = nodes.map(join);
      }
    }
    const pNode = pp.length ? getNode(d, pp, selRoot) : null;
    let [tp, at]: [RP, number] = [pp, firstP.at(-1) ?? 0];
    if (isEl(pNode) && !allowsAll(d, pNode.type, ins)) {
      if (
        deduped.length !== 1 ||
        !isEl(dest) ||
        s.isVoid(dest.type) ||
        !allowsAll(d, dest.type, ins)
      ) {
        return canInsert(d, pp, ins, selRoot);
      }
      t.removeNodes(firstP, 0, dest.children.length, selRoot);
      [tp, at] = [firstP, 0];
    } else {
      rmPaths(d, deduped, selRoot);
    }
    return insertSelect(d, tp, at, ins, selRoot);
  }
  if (!targetSel || (targetSel.kind !== 'text' && !isRangeLike(targetSel))) {
    t.insertNodes([], rootKids(d, selRoot).length, nodes, selRoot);
    return true;
  }
  const isInl = (n: Desc): boolean => isTxt(n) || isInline(d, n);
  const isMerge = (n: Desc | null | undefined, allowObj = false): n is El =>
    isBlkEl(d, n) &&
    (allowObj || !s.isObject(n.type)) &&
    n.children.length > 0 &&
    n.children.every(isInl);
  const r = selRoot ?? targetSel.root ?? trySelectionRoot(targetSel);
  const insInl = (p: Pt, list: readonly Desc[]): true => {
    insertInlineAt(d, p, list, normR(r));
    return true;
  };
  const stored = d.curStoredMarks;
  const expanded = isExp(targetSel.anchor, targetSel.focus);
  const whole =
    !proposing &&
    expanded &&
    coversWhole(d, targetSel.anchor, targetSel.focus, r);
  let pt = targetSel.anchor;
  if (expanded) {
    const col = collapseRange(d, targetSel, r, proposing);
    if (proposing && !col) return false;
    pt = col ?? pt;
  }
  if (whole) {
    resetWholeRoot(d, r);
    pt = pointsStart(t, [0], r) ?? pt;
  }
  if (nodes.every(isTxt)) {
    const text = nodes.map((n) => n.text).join('');
    if (text) {
      if (stored !== null) {
        collapseTo(d, pt, r);
        t.setStoredMarks(stored);
        insertTextAtSel(d, text, { root: r });
      } else {
        textInsertAt(t, pt, text, r);
        collapseTo(d, { offset: pt.offset + text.length, path: pt.path }, r);
      }
    }
    return true;
  }
  if (nodes.every(isInl)) return insInl(pt, nodes);
  const bp = rawP(
    pt.path.length > 1 ? pt.path.slice(0, -1) : [pt.path[0] ?? 0]
  );
  const [pp, bIdx] = parentIdx(bp);
  const curBlk = getNode(d, bp, r);
  const emptyB =
    isBlkEl(d, curBlk) &&
    curBlk.children.length === 1 &&
    isTxt(curBlk.children[0]) &&
    !curBlk.children[0].text.length;
  const emptyP = emptyB && isParaType(curBlk.type);
  const first = nodes[0];
  const [openS, openE] = [
    isNumber(slice.openStart) ? slice.openStart : 0,
    isNumber(slice.openEnd) ? slice.openEnd : 0,
  ];
  const single = nodes.length === 1 && isEl(first) ? first : null;
  if (single && isMerge(single, true)) {
    const openBlk =
      (openS > 0 || openE > 0) &&
      (!emptyP || (single.listType && origCount === 1)) &&
      !s.isObject(single.type);
    const plainP =
      isParaType(single.type) &&
      keysOf(single).every(
        (k) =>
          k === 'type' ||
          k === 'children' ||
          k === 'id' ||
          single[k] === undefined
      ) &&
      isEl(curBlk) &&
      !emptyB &&
      curBlk.children.every(isInl);
    if (openBlk || plainP) return insInl(pt, single.children);
  }
  if (
    proposing &&
    single?.type === 'paragraph' &&
    single.children.every(isTxt) &&
    !emptyP &&
    isEl(curBlk) &&
    curBlk.type === 'paragraph'
  ) {
    const inl = single.children.filter((c) => isTxt(c) && c.text.length > 0);
    if (inl.length) insertSelect(d, bp, splitForIns(d, pt, r), inl, r);
    return true;
  }
  const prefixLen =
    !pp.length && isMain(r) ? (s.rootConstraint?.prefix.length ?? 0) : 0;
  const inPrefix = prefixLen > 0 && bIdx < prefixLen;
  const rebaseFns = facetOf(d, sliceRebaseFacet);
  const isList = (el: El) => Boolean(el.listType || el.listStyleType);
  const rebase = (
    list: readonly Desc[],
    target: Desc | null | undefined,
    out = false
  ) =>
    rebaseFns.reduce(
      (cur, h) =>
        h(
          d,
          target as El,
          out ? rawParent(pp) : rawChild(pp, bIdx),
          cur,
          emptyB && !inPrefix && !out,
          r
        ) ?? cur,
      list
    );
  if (
    emptyB &&
    openS &&
    nodes.length === 1 &&
    origCount > 1 &&
    isEl(first) &&
    !s.isObject(first.type) &&
    !nodeText(first)
  ) {
    return false;
  }
  const parent = pp.length ? getNode(d, pp, r) : undefined;
  if (
    emptyB &&
    isEl(parent) &&
    isEl(first) &&
    isList(first) &&
    !s.canPlace(nodes, { parent, replace: true })
  ) {
    const outer = rawParent(pp);
    const landed = rebase(nodes, null, true);
    if (!outer.length && !allowsAll(d, 'root', landed)) return false;
    return insertSelect(d, outer, (pp.at(-1) ?? 0) + 1, landed, r);
  }
  const rebased = [...rebase(nodes, curBlk)];
  const head = rebased[0];
  const listHead = isEl(head) && isList(head);
  const keepTgt =
    emptyB &&
    isEl(curBlk) &&
    isEl(head) &&
    openS > 0 &&
    head.children.every(isInl) &&
    (inPrefix ||
      (!pp.length && !allows(d, 'root', head.type)) ||
      !listHead ||
      (Boolean(head.childRoots) && !slice.roots));
  if (keepTgt) rebased[0] = { ...curBlk, children: head.children };
  else if (listHead && emptyB && isEl(curBlk) && !head.id && curBlk.id) {
    rebased[0] = {
      ...head,
      id: curBlk.id,
      ...(curBlk.textAlign ? { textAlign: curBlk.textAlign } : {}),
    };
  }
  const violatesRoot = (delta: number) =>
    !pp.length &&
    isMain(r) &&
    (!allowsAll(d, 'root', rebased) ||
      (isNumber(s.rootMax) && rootKids(d, r).length + delta > s.rootMax));
  const startsNonTxt =
    isEl(first) &&
    !s.isInline(first.type) &&
    (s.isVoid(first.type) ||
      s.isObject(first.type) ||
      first.type === 'image' ||
      first.type === 'img' ||
      !first.children.every(isInl));
  if (
    (keepTgt || !inPrefix) &&
    (emptyP || (emptyB && (startsNonTxt || listHead || keepTgt)))
  ) {
    if (violatesRoot(rebased.length - 1)) return false;
    if (keepTgt && isEl(head)) {
      nodesReplaceChildren(t, head.children, { at: bp, root: r });
      if (rebased.length > 1) t.insertNodes(pp, bIdx + 1, rebased.slice(1), r);
    } else {
      nodesReplace(t, rebased, { at: bp, root: r });
    }
    selectEdge(d, rawChild(pp, bIdx + rebased.length - 1), r);
    return true;
  }
  if (
    !inPrefix &&
    isMerge(curBlk) &&
    (rebased.length > 1 || !isMerge(rebased[0]))
  ) {
    const atEdge = (edge: Pt | null) => Boolean(edge && !isExp(pt, edge));
    const [atS, atE] = [
      atEdge(pointsStart(t, bp, r)),
      atEdge(pointsEnd(t, bp, r)),
    ];
    const split = !atS && !atE;
    const last = rebased.at(-1);
    const multi = rebased.length > 1;
    const mergeLast = multi && (atS || split) && isMerge(last);
    const mergeFirst =
      multi &&
      (split || (atE && !mergeLast)) &&
      isMerge(head) &&
      (split ||
        openS ||
        !isEl(last) ||
        !s.getElementSlicePolicy?.(last.type)?.endMatter);
    if (mergeFirst || mergeLast || (split && !multi)) {
      const mid = multi
        ? rebased.slice(mergeFirst ? 1 : 0, mergeLast ? -1 : undefined)
        : rebased;
      if (violatesRoot(mid.length + (split ? 1 : 0))) return false;
      if (split) t.splitNode(pt.path, pt.offset, undefined, r);
      if (mergeFirst) {
        const end = split ? pointsEnd(t, bp, r) : pt;
        if (end) insInl(end, head.children);
      }
      const idx = bIdx + (split || mergeFirst ? 1 : 0);
      if (mid.length) t.insertNodes(pp, idx, mid, r);
      const right = idx + mid.length;
      if (mergeLast) {
        const start = pointsStart(t, rawChild(pp, right), r);
        if (start) insInl(start, last.children);
      } else {
        selectEdge(d, rawChild(pp, right - 1), r);
      }
      return true;
    }
  }
  if (violatesRoot(rebased.length)) return false;
  const insIdx = inPrefix
    ? Math.max(bIdx + 1, prefixLen)
    : !pt.offset && !pt.path.at(-1) && !emptyB && !openS && !openE
      ? bIdx
      : bIdx + 1;
  return insertSelect(d, pp, insIdx, rebased, r);
};
const diffChildList = (
  d: Draft,
  pp: Path,
  getPrev: (i: number) => Desc | undefined,
  prevLen: number,
  nextList: readonly Desc[],
  r: string | undefined,
  allowPatch: boolean
) => {
  const t = d.txHandle;
  const nextLen = nextList.length;
  const minLen = Math.min(prevLen, nextLen);
  let [prefix, suffix] = [0, 0];
  while (prefix < minLen && nodesEq(getPrev(prefix), nextList[prefix])) {
    prefix += 1;
  }
  while (
    suffix < minLen - prefix &&
    nodesEq(getPrev(prevLen - 1 - suffix), nextList[nextLen - 1 - suffix])
  ) {
    suffix += 1;
  }
  const rem = prevLen - prefix - suffix;
  const ins = nextList.slice(prefix, nextLen - suffix);
  if (!rem && !ins.length) return;
  if (rem > 0 && ins.length > 0 && rem <= 512 && ins.length <= 512) {
    const idHooks = sliceHooks(d).flatMap((h) =>
      h.diffNodeId ? [h.diffNodeId] : []
    );
    const nodeId = (n: Desc) =>
      isEl(n)
        ? (PU.nonEmptyString(n.id) ??
          idHooks.reduce<string | null>((acc, fn) => acc ?? fn(n), null))
        : null;
    const oldSpan = Array.from({ length: rem }, (_, i) =>
      getPrev(prefix + i)
    ).filter((n): n is Desc => n !== undefined);
    const usedOld = new Set<number>();
    const match = new Array<number>(ins.length).fill(-1);
    const needsPatch = new Set<number>();
    const claim = (j: number, i: number, patch?: boolean) => {
      usedOld.add(i);
      match[j] = i;
      if (patch) needsPatch.add(j);
    };
    const matchSpan = (mode: 'content' | 'exact' | 'patch') => {
      for (let j = 0; j < ins.length && usedOld.size < oldSpan.length; j += 1) {
        if (match[j] !== -1) continue;
        const target = ins[j];
        const id = mode === 'content' ? null : nodeId(target);
        if (mode !== 'content' && id === null) continue;
        for (let i = 0; i < oldSpan.length; i += 1) {
          if (
            usedOld.has(i) ||
            (id !== null && nodeId(oldSpan[i]) !== id) ||
            (mode !== 'patch' && !nodesEq(oldSpan[i], target))
          ) {
            continue;
          }
          claim(j, i, mode === 'patch');
          break;
        }
      }
    };
    matchSpan('exact');
    matchSpan('content');
    if (allowPatch && r !== undefined) {
      matchSpan('patch');
      if (oldSpan.length === ins.length) {
        for (let j = 0; j < ins.length; j += 1) {
          const [cand, target] = [oldSpan[j], ins[j]];
          if (
            match[j] !== -1 ||
            usedOld.has(j) ||
            !isEl(cand) ||
            !isEl(target)
          ) {
            continue;
          }
          const [a, b] = [nodeId(cand), nodeId(target)];
          if (a === null || b === null || a === b) claim(j, j, true);
        }
      }
    }
    if (usedOld.size) {
      const liveIds = oldSpan.map((_, i) => i);
      for (let k = liveIds.length - 1; k >= 0; k -= 1) {
        if (usedOld.has(liveIds[k])) continue;
        let s = k;
        while (s > 0 && !usedOld.has(liveIds[s - 1])) s -= 1;
        t.removeNodes(pp, prefix + s, k - s + 1, r);
        liveIds.splice(s, k - s + 1);
        k = s;
      }
      ins.forEach((n, j) => {
        const m = match[j];
        if (m !== -1) {
          const cur = liveIds.indexOf(m);
          if (cur !== -1 && cur !== j) {
            t.moveNode([...pp, prefix + cur], [...pp, prefix + j], r, r);
            liveIds.splice(j, 0, liveIds.splice(cur, 1)[0]);
          }
        } else {
          t.insertNodes(pp, prefix + j, [n], r);
          liveIds.splice(j, 0, -1);
        }
      });
      if (allowPatch && r !== undefined) {
        for (const j of needsPatch) {
          const m = match[j];
          if (m === -1) continue;
          const p = [...pp, prefix + j];
          const [pe, ne] = [oldSpan[m] as El, ins[j] as El];
          const patch = TU.collectRecordPatch(pe, ne, (k) => skipProp(ne, k));
          if (patch) t.setNodeProps(p, patch, r);
          diffChildList(
            d,
            p,
            (i) => pe.children[i],
            pe.children.length,
            ne.children,
            r,
            true
          );
        }
      }
      return;
    }
  }
  if (rem > 0) t.removeNodes(pp, prefix, rem, r);
  if (ins.length) t.insertNodes(pp, prefix, ins, r);
};
/** Repairs the document value against schema constraints in a transaction. */
export const valueRepair = (tx: Tx) => {
  const d = getTxDraft(tx);
  TO.assertOpen(d);
  d.repairRequested = true;
};
/** Replaces the root document children (and optional named roots) in a transaction. */
export const valueReplace = (
  tx: Tx,
  input:
    | DocVal
    | readonly Desc[]
    | {
        readonly document: DocVal;
        readonly schema?: unknown;
        readonly selection?: Sel | null;
      }
) => {
  const d = getTxDraft(tx);
  TO.assertOpen(d);
  if (isIntercepted(d, valueReplace, input)) return;
  const t = d.txHandle;
  const next = 'document' in input ? input.document : input;
  if ('document' in input) {
    assertEnvelopeSchema(input, d.activeSchema.identity());
    d.activeSchema.assertDocument(next, { unknown: 'preserve' });
  }
  if ('records' in next) validateSharedStateRecords(next.records);
  const standalone = !d.recordedSteps.length;
  d.valueReplaced = true;
  const doc = isArr(next) ? null : (next as DocVal);
  d.replacing = Boolean(doc && d.params.ids);
  const nextDoc = doc && d.params.ids ? d.params.ids.fill(doc) : doc;
  const prevChunks = getDocMainChunks(d.curValue);
  diffChildList(
    d,
    [],
    (i) => chunkedGet(prevChunks, i),
    prevChunks.length,
    nextDoc ? nextDoc.children : (next as readonly Desc[]),
    undefined,
    false
  );
  if (!nextDoc) {
    if (standalone) d.replacementEnd = d.recordedSteps.length;
    return;
  }
  const [prevRoots, nextRoots] = [d.curValue.roots ?? {}, nextDoc.roots ?? {}];
  for (const rName of keysOf(nextRoots)) assertKey(rName, 'root name');
  for (const rName of keysOf(prevRoots)) {
    if (!hasOwn(nextRoots, rName)) TO.deleteRoot(d, rName);
  }
  for (const [rName, nextNodes] of entriesOf(nextRoots)) {
    if (nextNodes === undefined) continue;
    const prev = readR(prevRoots, rName);
    if (prev === undefined) TO.createRoot(d, rName, nextNodes);
    else if (prev !== nextNodes) {
      diffChildList(d, [], (i) => prev[i], prev.length, nextNodes, rName, true);
    }
  }
  const [prevRecs, nextRecs] = [
    d.curValue.records ?? {},
    nextDoc.records ?? {},
  ];
  const retained: Record<string, { onReplace?: string }> = {};
  if (
    !('document' in input) &&
    !('records' in next) &&
    !t.tags.has?.('collaboration-snapshot')
  ) {
    for (const item of facetOf(d, schemaFacet)) {
      if (
        item.kind === 'raw' &&
        isObj(item.schema) &&
        isObj(item.schema.records)
      ) {
        Object.assign(retained, item.schema.records);
      }
    }
  }
  for (const col of new Set([...keysOf(prevRecs), ...keysOf(nextRecs)])) {
    if (retained[col]?.onReplace === 'retain') continue;
    TU.diffRecordMaps(
      hasOwn(prevRecs, col) ? prevRecs[col] : undefined,
      hasOwn(nextRecs, col) ? nextRecs[col] : undefined,
      (id) => TO.deleteRecord(d, col, id),
      (id, val) => TO.setRecord(d, col, id, val)
    );
  }
  d.replacing = false;
  d.params.ids?.replace(d.curValue);
  const rawMeta = (nextDoc as { metadata?: unknown }).metadata;
  const metaPatch = TU.collectRecordPatch(d.curValue.meta ?? TU.EMPTY_META, {
    ...(isObj(rawMeta) ? rawMeta : {}),
    ...(isObj(nextDoc.meta) ? nextDoc.meta : {}),
  });
  if (metaPatch) TO.setMeta(d, metaPatch);
  const { selection } = input as { readonly selection?: Sel | null };
  if (selection !== undefined) t.setSelection(selection);
  if (standalone) d.replacementEnd = d.recordedSteps.length;
};
/** Creates a named content root with initial children in a transaction. */
export const rootsCreate = (tx: Tx, name: string, kids?: readonly any[]) => {
  const d = getTxDraft(tx);
  if (TI.isTxIntercepted(d)) d.txHandle.createRoot(name, kids);
  else TO.createRoot(d, name, kids);
};
/** Deletes a named content root in a transaction. */
export const rootsDelete = (tx: Tx, name: string) => {
  const d = getTxDraft(tx);
  if (TI.isTxIntercepted(d)) d.txHandle.deleteRoot(name);
  else TO.deleteRoot(d, name);
};
/** Forks a named content root into a new root key in a transaction. */
export function rootsFork(
  tx: Tx,
  newRoot: string,
  o: RO<{ at: Path | Desc | NodeKey | string; root?: string; slot: string }>
) {
  const [d, scope] = [getTxDraft(tx), getTxScope(tx)];
  const mapped = scope ? (scope.toRawOpts(o) as typeof o) : o;
  TO.assertOpen(d);
  assertKey(newRoot, 'root name');
  if (newRoot === 'main' || readR(d.curValue.roots, newRoot) !== undefined) {
    PU.failErr(`Root "${newRoot}" exists`);
  }
  const loc = locPath(d, mapped.at, normR(mapped.root));
  const oNode = loc ? getNode(d, loc.path, loc.root) : null;
  if (!loc || !isEl(oNode)) {
    PU.failErr(`Invalid target for root slot "${mapped.slot}"`);
  }
  const cr = PU.asObject(oNode.childRoots) as
    | Record<string, string>
    | undefined;
  const oldR = cr && hasOwn(cr, mapped.slot) ? cr[mapped.slot] : undefined;
  if (!isString(oldR) || !safeKey(oldR)) {
    PU.failErr(`No root in slot "${mapped.slot}"`);
  }
  const src =
    readR(d.curValue.roots, oldR) ?? PU.failErr(`Missing root "${oldR}"`);
  let seen = false;
  const shared = TU.visitAllRootRefs(
    d.curValue.children,
    d.curValue.roots,
    (ref, n, s, or) => {
      if (ref !== oldR) return false;
      if (seen || n !== oNode || s !== mapped.slot || or !== loc.root) {
        return true;
      }
      seen = true;
      return false;
    }
  );
  const remap = new Map([[oldR, newRoot]]);
  const prev = d.curSel;
  TO.createRoot(
    d,
    newRoot,
    shared ? copyWithRoots(d, src, remap) : clone(src as Desc[])
  );
  TO.setNodeProps(
    d,
    loc.path,
    { childRoots: { ...cr, [mapped.slot]: newRoot } },
    loc.root
  );
  if (!shared) TO.deleteRoot(d, oldR);
  const fc = (
    d.params.editor as
      | { __focusedContentRootCopy?: Record<string, any> | null }
      | undefined
  )?.__focusedContentRootCopy;
  if (shared && fc) {
    const [cR, p] = [normR(fc.ownerRoot), fc.ownerPath];
    const sameP =
      isArr(p) &&
      (isAnc(loc.path, p) ||
        (!pathCmp(p, loc.path) && (!fc.slot || fc.slot === mapped.slot)));
    if (!(cR === loc.root && sameP) && !(cR !== undefined && remap.has(cR))) {
      return;
    }
  }
  if (!prev || prev.kind === 'record') return;
  const multi = prev.kind === 'multi-range';
  const r0 = multi
    ? trySelectionRoot(prev.ranges[0])
    : prev.kind === 'text'
      ? trySelectionRoot(prev)
      : undefined;
  const selR = normR(prev.root ?? r0);
  const root = selR && remap.get(selR);
  if (!root) return;
  const rm = (r: { anchor: Pt; focus: Pt }) => ({
    anchor: { ...r.anchor, root },
    focus: { ...r.focus, root },
  });
  if (multi) {
    try {
      if (
        !prev.ranges.some(
          (r) => normR(resolveSelectionRoot(r) ?? prev.root) !== selR
        )
      ) {
        setSelection(d, { ...prev, ranges: prev.ranges.map(rm), root });
      }
    } catch {
      // ignore mixed-root multi-range
    }
  } else if (prev.kind === 'text') {
    setSelection(d, { ...prev, ...rm(prev), root });
  } else if (prev.kind === 'node' || prev.kind === 'grid') {
    setSelection(d, { ...prev, root });
  }
}
/** Replaces the children of a named content root in a transaction. */
export const rootsReplace = (
  tx: Tx,
  name: string,
  kids: DocVal | readonly any[]
) => {
  const d = getTxDraft(tx);
  const next = isArr(kids) ? kids : (kids as DocVal).children;
  const cur = readR(d.curValue.roots, name);
  if (cur === undefined) d.txHandle.createRoot(name, next);
  else if (cur !== next) {
    diffChildList(d, [], (i) => cur[i], cur.length, next, name, true);
  }
};
function scanRefs(n: Desc | null | undefined, tgt?: string) {
  if (!isEl(n)) return null;
  const rec = n as Rec;
  for (const f of ['childRoots', 'contentRoots'] as const) {
    for (const [slot, val] of entriesOf(PU.asObject(rec[f]) ?? {})) {
      if (tgt !== undefined ? val === tgt : PU.nonEmptyString(val)) {
        return tgt !== undefined ? slot : (val as string);
      }
    }
  }
  return tgt !== undefined
    ? rec.childRoot === tgt
      ? 'default'
      : null
    : (PU.nonEmptyString(rec.childRoot) ?? null);
}
export const elementReferencesChildRoot = (
  n: Desc | null | undefined,
  t: string
) => scanRefs(n, t);
export const getFirstChildRootOfElement = (n: Desc) => scanRefs(n);
const boundaryPt = (
  e: Editor,
  p: Path,
  r: string | undefined,
  edge: 'end' | 'start'
) => {
  const { doc } = readStateOf(e);
  const kidsOf = (root?: string) =>
    !root || root === 'main' ? doc.children : (readR(doc.roots, root) ?? []);
  return NQ.findEdgeTextPointIn(
    (path, root) => getNodeAt(kidsOf(root), path),
    kidsOf,
    p,
    edge === 'end',
    r
  );
};
export const getRootBoundaryPointInEditor = (
  e: Editor,
  k: string,
  edge: 'end' | 'start'
) => boundaryPt(e, [], k === 'main' ? undefined : k, edge);
export const getBlockBoundaryPointInEditor = (
  e: Editor,
  i: number,
  r: string | undefined,
  edge: 'end' | 'start'
) => boundaryPt(e, [i], r, edge);
export function findChildRootOwner(
  e: Editor,
  ck: string
): {
  readonly childRoot: string;
  readonly ownerPath: Path;
  readonly ownerRoot: string;
  readonly slot?: string;
} | null {
  const val = readStateOf(e).doc;
  const scan = (
    ns: readonly Desc[],
    ownerRoot: string,
    pre: Path
  ): {
    readonly childRoot: string;
    readonly ownerPath: Path;
    readonly ownerRoot: string;
    readonly slot?: string;
  } | null => {
    for (let i = 0; i < ns.length; i += 1) {
      const n = ns[i];
      if (!isEl(n)) continue;
      const p = [...pre, i];
      const slot = scanRefs(n, ck);
      if (slot !== null) {
        return { childRoot: ck, ownerPath: p, ownerRoot, slot };
      }
      const hit = scan(n.children, ownerRoot, p);
      if (hit) return hit;
    }
    return null;
  };
  for (const [rk, ns] of [
    ['main', val.children] as const,
    ...entriesOf(val.roots ?? {}),
  ]) {
    const hit = rk !== ck && isArr(ns) ? scan(ns, rk, []) : null;
    if (hit) return hit;
  }
  return null;
}
/** Reads a record collection or single record by `id` from any `Reader` (`Editor`, `Tx`, `EditorState`). */
export function recordGet(reader: Reader, collection: RRef, id?: string): any {
  if (TI.TX_DRAFT in reader) {
    const tx = reader as unknown as Tx;
    const s = getTxScope(tx);
    if (s?.isProjected) return s.readViewRecord(collection, id);
    const col = TO.getRecordCollection(getTxDraft(tx), collection);
    return id === undefined ? col : getOwn(col, id);
  }
  const st = readStateOf(reader);
  const k = TU.resolveCollectionKey(collection);
  if (st.destroyed || !safeKey(k)) return undefined;
  const col = getOwn(st.doc.records, k);
  return id === undefined ? col : getOwn(col, id);
}
/** Returns true when `id` exists in `collection` on `reader`. */
export const recordHas = (r: Reader, c: RRef, id: string): boolean =>
  recordGet(r, c, id) !== undefined;
/** Returns `[id, value]` entries for `collection` on `reader`. */
export const recordEntries = (
  r: Reader,
  c: RRef
): ReadonlyArray<readonly [string, any]> => {
  const col = recordGet(r, c);
  return PU.isPlainObj(col) ? entriesOf(col) : [];
};
/** Lists all record values from a visible record collection in `reader`. */
export const recordList = (r: Reader, c: RRef): readonly any[] => {
  const col = recordGet(r, c);
  return PU.isPlainObj(col) ? Object.values(col) : [];
};
/** Sets a record in `collection` at `id` inside `tx`. */
export const recordSet = (tx: Tx, c: RRef, id: string, val?: unknown): void =>
  TO.setRecord(getTxDraft(tx), TU.resolveCollectionKey(c), id, val);
/** Deletes a record from `collection` at `id` inside `tx`. */
export const recordDelete = (tx: Tx, c: RRef, id: string): void =>
  TO.deleteRecord(getTxDraft(tx), TU.resolveCollectionKey(c), id);
/** Shallow-merges `patch` (or `{ set, unset }`) into `collection[id]` inside `tx`. */
export function recordPatch(tx: Tx, c: RRef, id: string, patch?: Rec): void {
  if (!isObj(patch)) return;
  const key = TU.resolveCollectionKey(c);
  const cur = recordGet(tx, key, id);
  const base = PU.isPlainObj(cur) ? { ...cur } : {};
  const setObj = PU.isPlainObj(patch.set) ? patch.set : null;
  const unset = isArr(patch.unset) ? patch.unset : null;
  const ks = keysOf(patch);
  if (
    ks.length &&
    ks.every((k) => k === 'set' || k === 'unset') &&
    (setObj || unset)
  ) {
    for (const [k, v] of entriesOf(setObj ?? {})) {
      if (v === undefined) delete base[k];
      else base[k] = v;
    }
    for (const k of unset ?? []) if (isString(k)) delete base[k];
    tx.setRecord(key, id, base);
  } else {
    tx.setRecord(key, id, { ...base, ...patch });
  }
}
