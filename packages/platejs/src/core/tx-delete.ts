import * as C from './clone';
import { findAncestor, findEdgeTextPointIn, isEmptyNode } from './node-query';
import { isNumber, isPlainObj, isString } from './plugin-utils';
import { graphemeStep, words } from './render-values';
import { findElement } from './schema';
import { mintRawPath, rawChild, rawParent, type RawPath } from './scope-coords';
import { TABLE_BOUNDARY_TYPES, TABLE_CELL_TYPES } from './selected-cells';
import { normalizeRoot } from './step-validate';
import { getNodeAtDoc } from './steps';
import * as TX from './tx-operations';
import type { TxDraft } from './tx-types';
import { optRoot, parentAndIndex } from './tx-utils';
import type * as T from './types';
import { isElementNode, isTextNode } from './types';

const DEF_INLINE =
  /*#__PURE__*/
  words('a comment date inline_equation link mention span');
const DEF_VOID =
  /*#__PURE__*/
  words('hr image img');
export const INVALID_ROOT =
  /*#__PURE__*/
  Symbol('invalidRoot');
export const isRangeLike = (
  v: unknown
): v is {
  readonly anchor: T.Point;
  readonly focus: T.Point;
  readonly root?: string;
} => isPlainObj(v) && Boolean(v.anchor && v.focus);
export const isPointLike = (v: unknown): v is T.Point =>
  isPlainObj(v) && Array.isArray(v.path) && isNumber(v.offset);
export const isRangeExpanded = (a: T.Point, f: T.Point): boolean =>
  !C.pathEquals(a.path, f.path) || a.offset !== f.offset;
export const orderRangePoints = (
  a: T.Point,
  f: T.Point
): readonly [T.Point, T.Point] =>
  C.comparePoints(a, f) <= 0 ? [a, f] : [f, a];
export function commonPathLength(a: T.Path, b: T.Path): number {
  let len = 0;
  for (const m = Math.min(a.length, b.length); len < m && a[len] === b[len];) {
    len += 1;
  }
  return len;
}
/** Walks a child list from start or end and returns the first non-null result. */
export function findInListDir<X, R>(
  list: readonly X[],
  rev: boolean,
  fn: (item: X, idx: number) => R | null,
  from = 0,
  to = list.length
): R | null {
  const step = rev ? -1 : 1;
  for (let i = rev ? to - 1 : from; i >= from && i < to; i += step) {
    const res = fn(list[i], i);
    if (res !== null) return res;
  }
  return null;
}
export const clampLeafOffset = (o: number, l: T.TextNode): number =>
  Math.max(0, Math.min(o, l.text.length));
/** Walks sibling subtrees in document direction starting from `path`, stopping on `'stop'`. */
export function findAdjacentNode<R>(
  path: T.Path,
  rev: boolean,
  getSibs: (p: T.Path) => readonly T.Descendant[] | null,
  visitText: (n: T.TextNode, p: T.Path) => R | 'stop' | null,
  visitEl: (n: T.ElementNode, p: T.Path) => R | 'stop' | null | undefined,
  minDepth = 0
): R | null {
  const edge = (n: T.Descendant, at: T.Path): R | 'stop' | null => {
    if (isTextNode(n)) return visitText(n, at);
    const hit = visitEl(n, at);
    return hit !== undefined
      ? hit
      : findInListDir(n.children, rev, (c, i) => edge(c, [...at, i]));
  };
  for (let d = path.length - 1; d >= minDepth; d -= 1) {
    const p = path.slice(0, d);
    const sibs = getSibs(p);
    if (!sibs) continue;
    const idx = path[d];
    const hit = findInListDir(
      sibs,
      rev,
      (n, i) => edge(n, [...p, i]),
      rev ? 0 : idx + 1,
      rev ? idx : sibs.length
    );
    if (hit !== null) return hit === 'stop' ? null : hit;
  }
  return null;
}
const nodeAt = (d: TxDraft, p: T.Path, r?: string) =>
  TX.getNode(d, mintRawPath(p), r);
const kidsAt = (d: TxDraft, p: T.Path, r?: string) =>
  TX.childrenAt(d, mintRawPath(p), r);
const isVoid = (d: TxDraft, n: T.Descendant | null | undefined): boolean =>
  Boolean(
    isElementNode(n) &&
    (d.activeSchema.isVoid(n.type) ||
      (!d.activeSchema.nodes.has(n.type) && DEF_VOID.has(n.type)))
  );
const isInlineAt = (d: TxDraft, p: T.Path, r?: string): boolean => {
  if (p.length < 2) return false;
  const rp = mintRawPath(p);
  const n = TX.getNode(d, rp, r);
  if (!isElementNode(n)) return false;
  const def = d.activeSchema.nodes.get(n.type);
  if (def?.inline !== undefined) return def.inline;
  if (d.activeSchema.isInline(n.type)) return true;
  if (isVoid(d, n)) return DEF_INLINE.has(n.type);
  const par = TX.getNode(d, rawParent(rp), r);
  return (
    (isElementNode(par) && par.children.some(isTextNode)) ||
    DEF_INLINE.has(n.type)
  );
};
const ancPath = (
  d: TxDraft,
  p: T.Path,
  r: string | undefined,
  pred: (n: T.ElementNode, p: T.Path) => boolean
): T.Path | null =>
  findAncestor(
    (q, rt) => getNodeAtDoc(d.curValue, q, normalizeRoot(rt)),
    p,
    r,
    null,
    pred,
    p.length
  )?.[1] ?? null;
const blkPath = (d: TxDraft, lp: T.Path, r?: string) => {
  let cur = lp.slice(0, -1);
  while (cur.length >= 2 && isInlineAt(d, cur, r)) cur = cur.slice(0, -1);
  return cur;
};
const hasVoidAnc = (d: TxDraft, p: T.Path, r?: string) =>
  ancPath(d, p, r, (n) => isVoid(d, n)) !== null;
const tblBound = (d: TxDraft, p: T.Path, r?: string) =>
  ancPath(d, p, r, (n) => TABLE_BOUNDARY_TYPES.has(n.type));
const xTbl = (d: TxDraft, a: T.Path, b: T.Path, r?: string) => {
  const [ta, tb] = [tblBound(d, a, r), tblBound(d, b, r)];
  return ta === null ? tb !== null : tb === null || !C.pathEquals(ta, tb);
};
const isEmpty = (d: TxDraft, n: T.Descendant | null) =>
  isEmptyNode(n, (el) => isVoid(d, el));
export const findAdjacentTextLeaf = (
  d: TxDraft,
  p: T.Path,
  rev: boolean,
  r?: string,
  pol?: 'stopAtVoid' | ((n: T.ElementNode) => boolean)
) =>
  findAdjacentNode<readonly [T.TextNode, T.Path]>(
    p,
    rev,
    (par) => kidsAt(d, par, r),
    (n, at) => [n, at],
    (n) =>
      pol === 'stopAtVoid'
        ? isVoid(d, n)
          ? 'stop'
          : undefined
        : pol?.(n)
          ? null
          : undefined
  );
const edgeText = (
  d: TxDraft,
  p: T.Path,
  isEnd: boolean,
  r?: string
): T.Point | null =>
  findEdgeTextPointIn(
    (q, rt) => getNodeAtDoc(d.curValue, q, normalizeRoot(rt)),
    (rt) => TX.getRootChildren(d, rt),
    p,
    isEnd,
    r,
    (el) => isVoid(d, el),
    undefined
  );
const removeAt = (d: TxDraft, p: T.Path, r?: string) => {
  const [par, idx] = parentAndIndex(p);
  d.operations.removeNodes(par, idx, 1, r);
};
const isReqPrefix = (d: TxDraft, p: T.Path, idx: number, r?: string) => {
  if (!p.length) {
    return !r && Boolean(d.activeSchema.rootConstraint?.prefix[idx]);
  }
  const n = nodeAt(d, p, r);
  return (
    isElementNode(n) &&
    Boolean(d.activeSchema.nodes.get(n.type)?.contentPrefix?.[idx])
  );
};
const pruneLeading = (d: TxDraft, p: T.Path, r?: string) => {
  for (let cur = mintRawPath(p); ;) {
    const n = TX.getNode(d, cur, r);
    const first = isElementNode(n) ? n.children[0] : undefined;
    const fp = rawChild(cur, 0);
    if (!isElementNode(first) || isVoid(d, first) || !isInlineAt(d, fp, r)) {
      break;
    }
    if (isEmpty(d, first)) {
      removeAt(d, fp, r);
      break;
    }
    cur = fp;
  }
};
const clearCells = (d: TxDraft, p: RawPath, r?: string): void => {
  const ops = d.operations;
  const n = TX.getNode(d, p, r);
  if (!isElementNode(n)) return;
  if (!TABLE_CELL_TYPES.has(n.type)) {
    for (let i = n.children.length - 1; i >= 0; i -= 1) {
      clearCells(d, rawChild(p, i), r);
    }
    return;
  }
  if (!n.children.length) return;
  if (n.children.length > 1) ops.removeNodes(p, 1, n.children.length - 1, r);
  const fp = rawChild(p, 0);
  const f = TX.getNode(d, fp, r);
  if (!f) return;
  if (isTextNode(f)) {
    if (f.text.length) ops.deleteText(fp, 0, f.text.length, r);
    return;
  }
  const ok = (ch: T.Descendant) =>
    isTextNode(ch) || (isElementNode(ch) && d.activeSchema.isInline(ch.type));
  if (
    d.activeSchema.isVoid(f.type) ||
    TABLE_BOUNDARY_TYPES.has(f.type) ||
    f.type === 'ol' ||
    f.type === 'ul' ||
    !f.children.every(ok)
  ) {
    ops.removeNodes(p, 0, 1, r);
    ops.insertNodes(p, 0, [{ children: [{ text: '' }], type: 'paragraph' }], r);
    return;
  }
  if (
    f.children.length === 1 &&
    isTextNode(f.children[0]) &&
    !f.children[0].text
  ) {
    return;
  }
  if (f.children.length) ops.removeNodes(fp, 0, f.children.length, r);
  ops.insertNodes(fp, 0, [{ text: '' }], r);
};
/** Removes `nodePath`, prunes emptied inline ancestors up to `blockPath`, and places caret safely. */
export const removeAndSettleInline = (
  d: TxDraft,
  nodePath: T.Path,
  blockPath: T.Path | undefined,
  r: string | undefined,
  mergeText: boolean
): T.Point | null => {
  const ops = d.operations;
  let [par, idx] = parentAndIndex(nodePath);
  ops.removeNodes(par, idx, 1, r);
  const stop = blockPath?.length ?? par.length;
  while (par.length > stop) {
    const pn = nodeAt(d, par, r);
    if (!isElementNode(pn) || !isEmpty(d, pn)) break;
    [par, idx] = parentAndIndex(par);
    ops.removeNodes(par, idx, 1, r);
  }
  const rawP = mintRawPath(par);
  const parent = TX.getNode(d, rawP, r);
  if (!isElementNode(parent)) return null;
  if (mergeText) {
    const off = TX.mergeTextAt(d, rawP, idx, r, false, true);
    if (off !== undefined) {
      return { offset: off, path: rawChild(rawP, idx - 1) };
    }
  }
  for (const [ci, isEnd] of [
    [idx - 1, true],
    [idx, false],
  ] as const) {
    const ch = parent.children[ci];
    if (!ch) continue;
    const cp = rawChild(rawP, ci);
    const pt = !blockPath
      ? TX.findEdgeTextPoint(d, cp, isEnd, r)
      : isTextNode(ch) || isInlineAt(d, cp, r)
        ? edgeText(d, cp, isEnd, r)
        : null;
    if (pt) return pt;
  }
  const at = Math.min(idx, parent.children.length);
  ops.insertNodes(par, at, [{ text: '' }], r);
  return { offset: 0, path: rawChild(rawP, at) };
};
function stripTextMarks(kids: readonly T.Descendant[]): T.Descendant[] {
  const out: T.Descendant[] = [];
  for (const ch of kids) {
    const next = isTextNode(ch)
      ? { text: ch.text, ...(ch.authored ? { authored: ch.authored } : {}) }
      : C.cloneValue(ch);
    const prev = out.at(-1);
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(next) &&
      C.hasSameLeafMarks(prev, next)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + next.text };
    } else out.push(next);
  }
  return out;
}
function mergeBlocksAfterDelete(
  d: TxDraft,
  r: string | undefined,
  sBlk: T.Path,
  survEnd: T.Path,
  common: T.Path,
  res: T.Point
): T.Point {
  const ops = d.operations;
  const schema = d.activeSchema;
  const [rawS, rawE] = [mintRawPath(sBlk), mintRawPath(survEnd)];
  const [sNode, eNode] = [TX.getNode(d, rawS, r), TX.getNode(d, rawE, r)];
  if (isVoid(d, eNode) && !isVoid(d, sNode)) {
    removeAt(d, survEnd, r);
    return res;
  }
  if (isVoid(d, sNode) && !isVoid(d, eNode)) {
    removeAt(d, sBlk, r);
    return (
      TX.findEdgeTextPoint(d, rawS, false, r) ?? {
        offset: 0,
        path: rawChild(rawS, 0),
      }
    );
  }
  if (!isElementNode(sNode) || !isElementNode(eNode)) return res;
  const [sDef, eDef] = [
    schema.nodes.get(sNode.type),
    schema.nodes.get(eNode.type),
  ];
  if (
    sDef?.isolating ||
    eDef?.isolating ||
    hasVoidAnc(d, sBlk, r) ||
    hasVoidAnc(d, survEnd, r)
  ) {
    return res;
  }
  if (!schema.canPlace(eNode.children, { parentType: sNode.type })) return res;
  const [sPlain, ePlain] = [sDef?.slice?.plainText, eDef?.slice?.plainText];
  const cl = common.length;
  const samePar = sBlk.length === cl + 1 && survEnd.length === cl + 1;
  if (
    ePlain &&
    !sPlain &&
    samePar &&
    isEmpty(d, sNode) &&
    !isReqPrefix(d, common, sBlk[cl], r)
  ) {
    removeAt(d, sBlk, r);
    return { ...res, offset: 0, path: [...sBlk, 0] };
  }
  const strip = sPlain && !ePlain;
  const kids: readonly T.Descendant[] = strip
    ? stripTextMarks(eNode.children)
    : C.cloneValue(eNode.children);
  const k0 = kids[0];
  const trivial =
    !kids.length ||
    (kids.length === 1 &&
      isTextNode(k0) &&
      !k0.text &&
      Object.keys(k0).length === 1);
  const lastS = sNode.children.at(-1);
  if (
    samePar &&
    !strip &&
    (!trivial || !kids.length || (lastS && C.hasSameLeafMarks(lastS, k0)))
  ) {
    ops.joinNodes(survEnd, r);
    return res;
  }
  const insIdx = C.pathIsAncestor(sBlk, survEnd)
    ? Math.min(sNode.children.length, (res.path[sBlk.length] ?? 0) + 1)
    : sNode.children.length;
  removeAt(d, survEnd, r);
  for (let cur = rawParent(rawE); cur.length > cl; cur = rawParent(cur)) {
    const n = TX.getNode(d, cur, r);
    if (
      !isElementNode(n) ||
      n.children.length > 0 ||
      TABLE_BOUNDARY_TYPES.has(n.type)
    ) {
      break;
    }
    removeAt(d, cur, r);
  }
  if (!trivial) {
    const safeIdx = Math.min(insIdx, TX.childrenAt(d, rawS, r).length);
    ops.insertNodes(sBlk, safeIdx, kids, r);
    TX.mergeTextAt(d, rawS, safeIdx, r, false, true);
  }
  return res;
}
export const deleteExpandedTextRange = (
  d: TxDraft,
  rawAnchor: T.Point,
  rawFocus: T.Point,
  rawRoot?: string,
  unhangHanging = true
): T.Point | null => {
  const ops = d.operations;
  const r = normalizeRoot(rawRoot);
  const ep = (pt: T.Point) => {
    const n = nodeAt(d, pt.path, r);
    return !n
      ? null
      : isTextNode(n)
        ? { offset: clampLeafOffset(pt.offset, n), path: pt.path }
        : edgeText(d, pt.path, pt.offset !== 0, r);
  };
  const [anchor, focus] = [ep(rawAnchor), ep(rawFocus)];
  if (!anchor || !focus) return null;
  const [start, initEnd] = orderRangePoints(anchor, focus);
  let end = initEnd;
  const [sb0, eb0] = [blkPath(d, start.path, r), blkPath(d, end.path, r)];
  if (
    (hasVoidAnc(d, start.path, r) || hasVoidAnc(d, end.path, r)) &&
    C.pathEquals(sb0, eb0)
  ) {
    return null;
  }
  if (!start.offset && !end.offset && !C.pathEquals(start.path, end.path)) {
    const [sf, ef] = [edgeText(d, sb0, false, r), edgeText(d, eb0, false, r)];
    if (
      C.pathCompare(sb0, eb0) < 0 &&
      !C.pathIsAncestor(sb0, eb0) &&
      !xTbl(d, sb0, eb0, r) &&
      sf &&
      C.pathEquals(start.path, sf.path) &&
      ef &&
      C.pathEquals(end.path, ef.path)
    ) {
      if (unhangHanging) {
        const prev = findAdjacentTextLeaf(d, end.path, true, r);
        if (
          prev &&
          !hasVoidAnc(d, prev[1], r) &&
          C.pathCompare(start.path, prev[1]) <= 0 &&
          !xTbl(d, sb0, blkPath(d, prev[1], r), r)
        ) {
          end = { offset: prev[0].text.length, path: prev[1] };
        }
      } else if (
        sb0.length === eb0.length &&
        C.pathEquals(sb0.slice(0, -1), eb0.slice(0, -1))
      ) {
        const [anc, sc] = parentAndIndex(sb0);
        const ec = eb0.at(-1);
        if (ec !== undefined && ec > sc && !isReqPrefix(d, anc, sc, r)) {
          const rawA = mintRawPath(anc);
          const before = TX.childrenAt(d, rawA, r).length;
          ops.removeNodes(anc, sc, ec - sc, r);
          const land = [
            ...anc,
            Math.max(
              0,
              ec - Math.max(0, before - TX.childrenAt(d, rawA, r).length)
            ),
          ];
          return {
            offset: 0,
            path: edgeText(d, land, false, r)?.path ?? start.path,
          };
        }
      }
    }
  }
  if (C.pathEquals(start.path, end.path)) {
    if (end.offset <= start.offset) return start;
    ops.deleteText(start.path, start.offset, end.offset - start.offset, r);
    const [pp, li] = parentAndIndex(start.path);
    const rpp = mintRawPath(pp);
    const par = pp.length ? TX.getNode(d, rpp, r) : null;
    if (
      !isElementNode(par) ||
      !TX.isRedundantEmptyLeaf(par, li, (_n, i) => isInlineAt(d, [...pp, i], r))
    ) {
      return start;
    }
    const prev = par.children[li - 1];
    ops.removeNodes(pp, li, 1, r);
    TX.mergeTextAt(d, rpp, li, r, false, true);
    if (li > 0) {
      const prevP = rawChild(rpp, li - 1);
      const prevNow = TX.getNode(d, prevP, r);
      if (isTextNode(prevNow)) {
        return {
          offset: isTextNode(prev) ? prev.text.length : prevNow.text.length,
          path: prevP,
        };
      }
      const e = edgeText(d, prevP, true, r);
      if (e) return e;
    }
    return edgeText(d, start.path, false, r) ?? start;
  }
  const cl = commonPathLength(start.path, end.path);
  if (cl >= start.path.length || cl >= end.path.length) return start;
  const [sBlk, eBlk] = [blkPath(d, start.path, r), blkPath(d, end.path, r)];
  const sameBlock = C.pathEquals(sBlk, eBlk);
  const crossT = !sameBlock && xTbl(d, sBlk, eBlk, r);
  const common = start.path.slice(0, cl);
  const rawCommon = mintRawPath(common);
  const [sChild, eChild] = [start.path[cl], end.path[cl]];
  const dropRange = (pp: T.Path, from: number, to: number, force = false) => {
    if (to <= from) return;
    if (!crossT) {
      ops.removeNodes(pp, from, to - from, r);
      return;
    }
    const inT = tblBound(d, pp, r) !== null;
    const rpp = mintRawPath(pp);
    for (let i = to - 1; i >= from; i -= 1) {
      const sp = rawChild(rpp, i);
      const sib = TX.getNode(d, sp, r);
      const isT =
        inT &&
        sib &&
        findElement([sib], (n) =>
          TABLE_BOUNDARY_TYPES.has(n.type) ? true : null
        );
      if (force || isT) clearCells(d, sp, r);
      else ops.removeNodes(pp, i, 1, r);
    }
  };
  const pruneStart = (): T.Point => {
    const cand = start.path.slice(0, -1);
    return cand.length > sBlk.length && isEmpty(d, nodeAt(d, cand, r))
      ? (removeAndSettleInline(d, cand, sBlk, r, sameBlock) ?? start)
      : start;
  };
  const trim = ({ offset, path }: T.Point, fromStart: boolean) => {
    const l = nodeAt(d, path, r);
    if (isTextNode(l)) {
      const len = fromStart
        ? l.text.length - offset
        : Math.min(offset, l.text.length);
      if (len > 0) ops.deleteText(path, fromStart ? offset : 0, len, r);
    }
    for (let dep = path.length - 1; dep > cl; dep -= 1) {
      const p = path.slice(0, dep);
      dropRange(
        p,
        fromStart ? path[dep] + 1 : 0,
        fromStart ? kidsAt(d, p, r).length : path[dep]
      );
    }
  };
  trim(end, false);
  dropRange(
    common,
    sChild + 1,
    eChild,
    crossT && tblBound(d, common, r) !== null
  );
  trim(start, true);
  if (crossT) return pruneStart();
  if (sameBlock) {
    const rp = rawChild(rawCommon, sChild + 1);
    const rn = TX.getNode(d, rp, r);
    if (rn) {
      if (isElementNode(rn)) pruneLeading(d, rp, r);
      const after = TX.getNode(d, rp, r);
      if (after && isEmpty(d, after)) ops.removeNodes(common, sChild + 1, 1, r);
    }
    const res = pruneStart();
    const [p, i] = parentAndIndex(res.path);
    TX.mergeTextAt(d, mintRawPath(p), i + 1, r, true, true);
    return res;
  }
  const before = TX.childrenAt(d, rawCommon, r).length;
  const res = pruneStart();
  const survEnd: T.Path = [
    ...common,
    sChild + 1 - (before - TX.childrenAt(d, rawCommon, r).length),
    ...new Array<number>(Math.max(0, eBlk.length - cl - 1)).fill(0),
  ];
  pruneLeading(d, survEnd, r);
  const out = mergeBlocksAfterDelete(d, r, sBlk, survEnd, common, res);
  return isTextNode(nodeAt(d, out.path, r))
    ? out
    : (edgeText(d, sBlk, false, r) ?? out);
};
function calcStepLen(
  text: string,
  start: number,
  rev: boolean,
  unit: string,
  dist: number
) {
  const len = rev ? start : text.length - start;
  if (!len || unit === 'block' || unit === 'line') return len;
  let cur = start;
  const dir = rev ? -1 : 1;
  const skip = (ws: boolean) => {
    while (
      (rev ? cur > 0 : cur < text.length) &&
      /\s/.test(text[rev ? cur - 1 : cur]) === ws
    ) {
      cur += dir;
    }
  };
  for (let i = 0; i < dist; i += 1) {
    if (unit === 'word') {
      skip(true);
      skip(false);
    } else {
      const st = graphemeStep(text, cur, !rev);
      if (!st) break;
      cur += rev ? -st : st;
    }
  }
  const moved = Math.abs(cur - start);
  return unit === 'word'
    ? Math.max(graphemeStep(text, start, !rev), moved)
    : moved;
}
export const deleteAtPoint = (
  d: TxDraft,
  pt: T.Point,
  r: string | undefined,
  updateSel: boolean,
  opts?: Record<string, unknown>
): void => {
  const ops = d.operations;
  const schema = d.activeSchema;
  const setSel = (p: T.Point | null) => {
    if (updateSel && p) {
      d.txHandle.setSelection({
        anchor: p,
        focus: p,
        kind: 'text',
        ...optRoot(r),
      });
    }
  };
  const rd = opts?.distance;
  const dist =
    isNumber(rd) && Number.isFinite(rd) && rd >= 1 ? Math.floor(rd) : 1;
  const leaf = nodeAt(d, pt.path, r);
  if (!leaf) return;
  if (!isTextNode(leaf) || hasVoidAnc(d, pt.path, r)) {
    const vp = ancPath(
      d,
      pt.path,
      r,
      (n) => schema.isInline(n.type) && schema.isVoid(n.type)
    );
    if (vp) setSel(removeAndSettleInline(d, vp, blkPath(d, vp, r), r, true));
    return;
  }
  const anchor = { offset: clampLeafOffset(pt.offset, leaf), path: pt.path };
  const rev = opts?.reverse !== false;
  const unit = isString(opts?.unit) ? opts.unit : 'character';
  if ((rev ? anchor.offset : leaf.text.length - anchor.offset) > 0) {
    const delLen = calcStepLen(leaf.text, anchor.offset, rev, unit, dist);
    const delStart = rev ? anchor.offset - delLen : anchor.offset;
    ops.deleteText(anchor.path, delStart, delLen, r);
    if (rev) setSel({ offset: delStart, path: anchor.path });
    return;
  }
  const curBlk = blkPath(d, anchor.path, r);
  const hit = findAdjacentNode<T.Path>(
    anchor.path,
    rev,
    (p) => kidsAt(d, p, r),
    (n) => (n.text.length > 0 ? 'stop' : null),
    (n, p) => (isInlineAt(d, p, r) ? (isVoid(d, n) ? p : undefined) : 'stop'),
    curBlk.length
  );
  if (hit) {
    setSel(removeAndSettleInline(d, hit, curBlk, r, true));
    return;
  }
  const adj = findAdjacentTextLeaf(d, anchor.path, rev, r, 'stopAtVoid');
  if (!adj) return;
  const [adjLeaf, adjPath] = adj;
  const adjBlk = blkPath(d, adjPath, r);
  const sameBlock = C.pathEquals(curBlk, adjBlk);
  const iso = (p: T.Path) => {
    const n = nodeAt(d, p, r);
    return isElementNode(n) && schema.nodes.get(n.type)?.isolating;
  };
  if (
    !sameBlock &&
    (iso(curBlk) || iso(adjBlk) || xTbl(d, curBlk, adjBlk, r))
  ) {
    return;
  }
  const adjEdge = rev ? adjLeaf.text.length : 0;
  const count = sameBlock
    ? calcStepLen(adjLeaf.text, adjEdge, rev, unit, dist)
    : 0;
  setSel(
    deleteExpandedTextRange(
      d,
      anchor,
      { offset: rev ? adjEdge - count : count, path: adjPath },
      r,
      false
    )
  );
};
