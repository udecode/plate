import {
  cloneValue,
  comparePoints as cmpPt,
  getNodeAt,
  isSafeObjectKey,
  pathCompare as cmpP,
  pathIsAncestor as isAnc,
  pathStartsWith as startsP,
  sameValue,
} from '../clone';
import { findElement } from '../commit-pipeline';
import type { Editor } from '../editor-types';
import { facet } from '../facet';
import { runReadHooks, sliceExportFacet } from '../facets';
import * as NQ from '../node-query';
import * as U from '../plugin-utils';
import { countWork } from '../ports';
import { type Reader, type ReadState, readStateOf } from '../reader';
import { graphemeStep } from '../render-values';
import {
  type CompiledSchema,
  extractSlice,
  type SchemaIdentity,
} from '../schema';
import {
  gridPaths,
  rectanglePaths,
  selectedCells,
  validPaths,
} from '../selected-cells';
import { explicitRootOf, getRootOpt } from '../selection-root';
import { normalizeMappedRoot } from '../step-mapping';
import { normalizeRoot } from '../step-validate';
import type { ContentSlice } from '../tree';
import * as TD from '../tx-delete';
import { getTxDraft, TX_DRAFT } from '../tx-internal';
import type { Transaction } from '../tx-types';
import { EMPTY_META, extractLeafMarks as rawMarks, optRoot } from '../tx-utils';
import * as T from '../types';
import {
  blockAt,
  blockCount,
  childrenGet,
  findNodeEntryWithRoot,
  nodeGet,
  nodeKey,
  nodesPath,
  rootGet,
  rootsGet,
  valueGet,
} from './roots';
import { selectionGet } from './selection-basic';

export {
  blockAt,
  blockCount,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesPath,
  rootGet,
  rootsGet,
  selectionGet,
  valueGet,
};

type N = T.Descendant;
type E = T.ElementNode;
type Txt = T.TextNode;
type P = T.Path;
type Pt = T.Point;
type Sel = T.Selection;
type NK = T.NodeKey;
type R = Reader;
type Rec = Record<string, unknown>;
type OptR = string | null;
type Entry<X extends N = N> = readonly [X, P];
type It<X = Entry> = IterableIterator<X>;
type PNode<X> = X extends { readonly __nodeType?: infer M }
  ? M extends E
    ? M
    : E
  : E;
type PEntry<X> = readonly [PNode<X> & Rec, P];
type NodeAt = P | N | NK | Pt | Sel | string;
type MatchG<X extends B, B extends N = N> = {
  readonly match: (n: B, p: P) => n is X;
};
type KeyP = { readonly key: string };
type StrRec = string | Rec | null;
type AboveO = {
  readonly at?: unknown;
  readonly match?: (n: E, p: P) => boolean;
  readonly root?: string;
  readonly type?: unknown;
  readonly [k: string]: unknown;
};
type PtRange = { readonly anchor: Pt; readonly focus: Pt };

/** Filter and traversal options for `nodesEntries`, `nodesFind`, `nodesSome`, and `nodesAbove`. */
export interface QueryNodesOptions {
  readonly at?: any;
  readonly match?: (node: N, path: P) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly reverse?: boolean;
  readonly root?: OptR;
  readonly type?: unknown;
  readonly voids?: boolean;
  readonly [key: string]: unknown;
}
/** Filter and traversal options for `nodesBlocks` and `nodesBlock`. */
export interface QueryBlocksOptions {
  readonly at?: any;
  readonly coverage?: string;
  readonly match?: (node: E, path: P) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: OptR;
  readonly type?: unknown;
}
/** Options for stepping text points in `pointsBefore` and `pointsAfter`. */
export interface QueryPointStepOptions {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'block' | 'character' | 'line' | 'offset' | 'word';
  readonly voids?: boolean;
}
/** Normalized text range returned by `rangesGet`. */
export interface QueryRange {
  readonly anchor: Pt & { readonly root?: string };
  readonly focus: Pt & { readonly root?: string };
  readonly root?: string;
}
/** Any location accepted by `rangesGet`, `pointsBefore`, and `pointsAfter`. */
export type QueryLocation = P | Pt | QueryRange | Sel | N | NK | string;
type QNO = QueryNodesOptions;
type QBO = QueryBlocksOptions;
type QLoc = QueryLocation | null;
type StepOpt = string | QueryPointStepOptions;

const { isArray } = Array;
const { hasOwn, keys, values } = Object;
const isEl = T.isElementNode;
const isTxt = T.isTextNode;
const sch = (r: R) => readStateOf(r).schema;
const live = (r: R) => {
  const s = readStateOf(r);
  return s.destroyed ? null : s;
};
const normR = (s: ReadState, root?: OptR) => {
  const r = root === null ? undefined : (root ?? s.root);
  return r === 'main' ? undefined : r;
};
const edgePointAtPath = (
  r: R,
  last: boolean,
  path: P,
  root?: string
): Pt | null =>
  NQ.findEdgeTextPointIn(
    (p, rt) => nodeGet(r, p, rt),
    (rt) => childrenGet(r, rt),
    path,
    last,
    root,
    undefined,
    root === 'main' ? 'main' : (normR(readStateOf(r), root) ?? null)
  );
function resolveEdgePoint(
  r: R,
  last: boolean,
  t?: P | N | NK | string,
  root?: string
): Pt | null {
  if (t === undefined || isArray(t)) {
    return edgePointAtPath(r, last, t ?? [], root);
  }
  const hit = findNodeEntryWithRoot(r, t, root);
  return hit ? edgePointAtPath(r, last, hit.entry[1], hit.root ?? root) : null;
}
/** Finds a single `[node, path]` entry by path, point, selection, node reference, key, or id. */
export function nodesGet<X extends N>(
  r: R,
  at: NodeAt | undefined,
  o: MatchG<X> & { readonly root?: OptR }
): Entry<X> | undefined;
export function nodesGet<X extends KeyP>(
  r: R,
  at: NodeAt | undefined,
  o: Rec & { readonly type: X }
): PEntry<X> | undefined;
export function nodesGet<X extends E>(
  r: R,
  at: X,
  o?: StrRec
): Entry<X> | undefined;
export function nodesGet(r: R, at?: NodeAt, o?: StrRec): Entry | undefined;
export function nodesGet(r: R, at?: NodeAt, o?: StrRec): Entry | undefined {
  const root = U.isString(o) ? o : explicitRootOf(o);
  const p = isArray(at)
    ? at
    : TD.isPointLike(at)
      ? at.path
      : TD.isRangeLike(at)
        ? at.anchor.path
        : null;
  const n = p
    ? nodeGet(r, p, root ?? (U.isObj(at) ? explicitRootOf(at) : undefined))
    : null;
  const hit: Entry | undefined = p
    ? n
      ? [n, p]
      : undefined
    : findNodeEntryWithRoot(r, at, root)?.entry;
  if (!hit || !U.isObj(o)) return hit;
  const types = NQ.extractFilterNodeTypes(o.type);
  return (types && (!isEl(hit[0]) || !types.has(hit[0].type))) ||
    (U.isFunction(o.match) && !(o.match as any)(hit[0], hit[1]))
    ? undefined
    : hit;
}
/** Returns the parent `[ElementNode, Path]` of `at`, or `undefined` at the top level. */
export function nodesParent(
  r: R,
  at: P | N | NK,
  root?: OptR
): Entry<E> | undefined {
  const p = isArray(at) ? at : nodesPath(r, at, root);
  const pp = p && p.length > 1 ? p.slice(0, -1) : null;
  const n = pp ? nodeGet(r, pp, root) : null;
  return pp && isEl(n) ? ([n, pp] as const) : undefined;
}
/** Returns the child list of the element at `at`, or top-level children when omitted. */
export function nodesChildren(
  r: R,
  at?: P | Sel | string,
  root?: OptR
): readonly N[] {
  if (U.isString(at)) return childrenGet(r, at);
  if (!isArray(at) || !at.length) return childrenGet(r, root);
  const n = nodeGet(r, at, root);
  return isEl(n) ? n.children : [];
}
/** Lazily iterates `[node, path]` entries matching `opts` in visible document order. */
export function nodesEntries<X extends N>(
  r: R,
  o: QNO & MatchG<X>
): It<Entry<X>>;
export function nodesEntries<X extends KeyP>(
  r: R,
  o: QNO & { readonly type: X }
): It<PEntry<X>>;
export function nodesEntries(
  r: R,
  o: QNO & { readonly type: string }
): It<Entry<E>>;
export function nodesEntries(r: R, o?: QNO): It;
export function* nodesEntries(r: R, o?: QNO): It {
  const raw = o?.at;
  let scopePath: P | null = null;
  let bounds: readonly [P, P] | null = null;
  let root: string | undefined = o?.root ?? undefined;
  if (isArray(raw)) scopePath = raw.length ? (raw as P) : null;
  else if (U.isString(raw) || U.isNumber(raw)) {
    const hit = findNodeEntryWithRoot(r, raw, root);
    if (!hit) return;
    scopePath = hit.entry[1].length ? hit.entry[1] : null;
    ({ root } = hit);
  } else if (U.isObj(raw)) {
    root ??= explicitRootOf(raw);
    bounds = NQ.queryBounds(raw);
  }
  const it = NQ.walkNodeEntries(
    (p) => nodeGet(r, p, root),
    blockCount(r, root),
    (i) => blockAt(r, i, root) ?? undefined,
    {
      bounds,
      match: o?.match,
      onVisit: (chk) => {
        countWork('walkedSlots');
        if (chk) countWork('tokenRangeVisits');
      },
      scopePath,
      types: NQ.extractFilterNodeTypes(o?.type),
    }
  );
  yield* o?.reverse ? [...it].reverse() : it;
}
const withSel = (r: R, o: QNO | undefined, chkRoot = false) => {
  const sel = readStateOf(r).selection;
  return o?.at === undefined &&
    sel?.kind === 'text' &&
    (!chkRoot ||
      o?.root === undefined ||
      normalizeMappedRoot(o.root) === normalizeMappedRoot(sel.root))
    ? { ...o, at: sel }
    : o;
};
/** Collects all `[node, path]` entries matching `opts` into an array. */
export const nodesToArray = (r: R, o?: QNO): Entry[] => [...nodesEntries(r, o)];
/** Returns the first `[node, path]` matching `opts` (defaulting to the current selection). */
export const nodesFind = (r: R, o?: QNO) =>
  nodesEntries(r, withSel(r, o, true)).next().value;
/** Returns true when at least one visible node matches `opts`. */
export const nodesSome = (r: R, o?: QNO): boolean =>
  !nodesEntries(r, o ? withSel(r, o) : o).next().done;
/** Returns the nearest matching ancestor `[ElementNode, Path]` above `opts.at` (or selection). */
export function nodesAbove<X extends E>(
  r: R,
  o: AboveO & MatchG<X, E>
): Entry<X> | undefined;
export function nodesAbove<X extends KeyP>(
  r: R,
  o: AboveO & { readonly type: X }
): PEntry<X> | undefined;
export function nodesAbove(r: R, o?: AboveO): Entry<E> | undefined;
export function nodesAbove(r: R, o?: AboveO): Entry<E> | undefined {
  const raw: any = o?.at ?? readStateOf(r).selection;
  if (
    !o?.at &&
    o?.root &&
    raw?.kind === 'text' &&
    (raw.root ?? 'main') !== o.root
  ) {
    return undefined;
  }
  const isKey = U.isNumber(raw) || U.isString(raw);
  const hit = isKey ? findNodeEntryWithRoot(r, raw, o?.root) : undefined;
  const paths: readonly P[] = isArray(raw)
    ? [raw]
    : hit
      ? [hit.entry[1]]
      : TD.isRangeLike(raw)
        ? TX_DRAFT in r
          ? [raw.anchor.path]
          : [raw.anchor.path, raw.focus.path]
        : U.isObj(raw) && raw.kind === 'node' && isArray(raw.paths)
          ? (raw.paths as readonly P[])
          : U.isObj(raw) && isArray(raw.path)
            ? [raw.path as P]
            : [];
  const first = paths[0];
  if (!first) return undefined;
  let len = first.length;
  let allEq = true;
  for (let i = 1; i < paths.length; i += 1) {
    const sh = TD.commonPathLength(first, paths[i]);
    if (sh !== first.length || sh !== paths[i].length) allEq = false;
    len = Math.min(len, sh);
  }
  return NQ.findAncestor(
    (p, rt) => nodeGet(r, p, rt),
    first,
    isKey ? hit?.root : (o?.root ?? explicitRootOf(raw)),
    NQ.extractFilterNodeTypes(o?.type),
    o?.match,
    allEq ? len - 1 : len
  );
}
/** Collects all visible block `[ElementNode, Path]` entries matching `opts`. */
export function nodesBlocks(r: R, o?: QBO): Array<Entry<E>> {
  const { schema, selection } = readStateOf(r);
  const at =
    o?.at !== undefined
      ? o.at
      : o?.mode !== undefined || o?.coverage !== undefined
        ? selection
        : undefined;
  const root = o?.root ?? getRootOpt(at);
  const mode = o?.mode ?? 'all';
  const types = NQ.extractFilterNodeTypes(o?.type);
  const sel = U.isObj(at) && 'kind' in at ? (at as unknown as Sel) : null;
  const cells = sel?.kind === 'grid' ? gridPaths(sel) : null;
  const nPaths = sel?.kind === 'node' ? validPaths(sel.paths) : null;
  const scope: P | null = isArray(at) && at.length ? at : null;
  const sNode = scope && nodeGet(r, scope, root);
  const sBlk = isEl(sNode) && !schema.isInline(sNode.type);
  const bounds =
    !cells && !nPaths?.length && !scope ? NQ.queryBounds(at) : null;
  const out: Array<Entry<E>> = [];
  const walk = (nodes: readonly N[], pre: P): boolean => {
    const start = out.length;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...pre, i];
      if (!isEl(n) || schema.isInline(n.type)) continue;
      if (scope) {
        if (isAnc(p, scope) && sBlk) {
          walk(n.children, p);
          continue;
        }
        if (!startsP(p, scope) && !isAnc(p, scope)) continue;
      }
      if (
        (nPaths?.length &&
          !nPaths.some((np) => startsP(p, np) || isAnc(p, np))) ||
        !NQ.intersectsRange(p, bounds)
      ) {
        continue;
      }
      const ok = (!types || types.has(n.type)) && (!o?.match || o.match(n, p));
      if (ok && mode !== 'lowest') out.push([n, p]);
      if (ok && mode === 'highest') continue;
      if (!walk(n.children, p) && ok && mode === 'lowest') out.push([n, p]);
    }
    return out.length > start;
  };
  if (cells !== null) {
    for (const cp of cells) {
      const c = nodeGet(r, cp, root);
      if (isEl(c)) walk(c.children, cp);
    }
  } else walk(childrenGet(r, root), []);
  return out;
}
/** Returns the primary visible block `[ElementNode, Path]` matching `opts`. */
export const nodesBlock = (r: R, o?: QBO): Entry<E> | undefined => {
  const { selection } = readStateOf(r);
  return nodesBlocks(r, {
    ...(o?.at === undefined && selection !== null ? { at: selection } : {}),
    mode: o?.mode ?? 'lowest',
    ...o,
  })[0];
};
/** Finds a visible element by its persistent `id`, returning `{ key, node, path, root? }` or `null`. */
export function nodesById(r: R, id: string | undefined, root?: OptR) {
  const s = readStateOf(r);
  const hit = id ? findNodeEntryWithRoot(r, id, root, true) : null;
  if (!hit || !isEl(hit.entry[0]) || hit.entry[0].id !== id) return null;
  const [node, path] = hit.entry;
  return {
    key: String(s.getNodeKey ? s.getNodeKey(node) : '') as NK,
    node,
    path,
    ...optRoot(hit.root ?? (s.root && s.root !== 'main' ? s.root : undefined)),
  };
}
/** Returns all visible block elements whose `type` matches `type`. */
export const nodesByType = (r: R, type: unknown, o?: QNO) =>
  NQ.extractFilterNodeTypes(type)?.size
    ? nodesBlocks(r, { ...o, match: undefined, type }).map(([node, path]) => ({
        node,
        path,
      }))
    : [];
/** Returns the first visible `[node, path]` at `at` (or `[0]`), if present. */
export function nodesFirst(r: R, at?: P | Sel, root?: string) {
  const p = isArray(at) && at.length ? at : [0];
  const n = nodeGet(r, p, root);
  return n ? ([n, p] as const) : undefined;
}
/** Returns the last top-level `[node, path]` in `root`, if present. */
export function nodesLast(r: R, root?: string) {
  const kids = childrenGet(r, root);
  const i = kids.length - 1;
  return i >= 0 ? ([kids[i], [i]] as const) : undefined;
}
/** Returns the `TextNode` at path `at`, or `null` when missing or non-text. */
export const nodesLeaf = (r: R, at?: P | Sel, root?: string): Txt | null => {
  const n = isArray(at) ? nodeGet(r, at, root) : null;
  return isTxt(n) ? n : null;
};
/** Returns true when `at` (or the root) contains no non-void text content. */
export function nodesIsEmpty(r: R, at?: N | P | Sel, root?: string): boolean {
  if (!at) return !childrenGet(r, root).length;
  const n = isArray(at)
    ? nodeGet(r, at, root)
    : 'children' in at || 'text' in at
      ? at
      : null;
  return !n || NQ.isEmptyNode(n, (c) => sch(r).isVoid(c.type));
}
/** Returns true when `node` is an inline element in `reader`'s schema. */
export const nodesIsInline = (r: R, n: N) => isEl(n) && sch(r).isInline(n.type);
/** Returns true when `node` is a void element in `reader`'s schema. */
export const nodesIsVoid = (r: R, n: N) => isEl(n) && sch(r).isVoid(n.type);
/** Returns true when `node` is non-void and not authored-deleted. */
export const nodesIsContent = (r: R, n: N): boolean => {
  const raw = (n as Rec).authored;
  return (
    !(
      raw &&
      (isArray(raw) ? raw : [raw]).some(
        (x) => U.isObj(x) && x.kind === 'delete'
      )
    ) && !nodesIsVoid(r, n)
  );
};
/** Resolves a path, point, range, selection, or two endpoints into a normalized `{ anchor, focus, root? }` range. */
export function rangesGet(
  r: R,
  aAt?: QLoc,
  fOrR?: QLoc,
  rootArg?: string
): QueryRange | null {
  const s = live(r);
  if (!s || aAt === null) return null;
  const startAt: QueryLocation = aAt === undefined ? [] : aAt;
  const roots = s.doc.roots ?? {};
  let toLoc: unknown;
  let expRoot = rootArg;
  if (U.isString(fOrR)) {
    if (
      rootArg === undefined &&
      (fOrR === 'main' ||
        hasOwn(roots, fOrR) ||
        !findNodeEntryWithRoot(r, fOrR, rootArg))
    ) {
      expRoot = fOrR;
    } else toLoc = fOrR;
  } else if (fOrR != null) toLoc = fOrR;
  const normOut = (v?: string) =>
    v === 'main' ? 'main' : normalizeRoot(v ?? s.root);
  const resolveEnd = (t: unknown, end: boolean, rt?: string): Pt | null => {
    if (TD.isPointLike(t)) {
      const rawR = rt ?? (t as { readonly root?: string }).root;
      const leaf = nodeGet(r, t.path, rawR);
      return isTxt(leaf)
        ? {
            offset: TD.clampLeafOffset(t.offset, leaf),
            path: t.path,
            ...optRoot(normOut(rawR)),
          }
        : null;
    }
    if (TD.isRangeLike(t)) {
      const [a, b] = TD.orderRangePoints(t.anchor, t.focus);
      return resolveEnd(end ? b : a, end, rt ?? getRootOpt(t));
    }
    return resolveEdgePoint(r, end, t as P | N | NK | string | undefined, rt);
  };
  const single =
    toLoc === undefined && TD.isRangeLike(startAt) ? startAt : undefined;
  const qRoot =
    expRoot ??
    (single ? getRootOpt(single) : (getRootOpt(startAt) ?? getRootOpt(toLoc)));
  const anchor = resolveEnd(single ? single.anchor : startAt, false, qRoot);
  const focus = resolveEnd(
    single ? single.focus : (toLoc ?? startAt),
    true,
    qRoot
  );
  return anchor && focus
    ? {
        anchor,
        focus,
        ...optRoot(normOut(qRoot ?? getRootOpt(anchor) ?? getRootOpt(focus))),
      }
    : null;
}
const CJK = String.raw`[\u2E80-\u2FFF\u3007\u3040-\u312F\u31A0-\u31BF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\u{20000}-\u{2A6DF}\u{2A700}-\u{2EE5F}\u{2F800}-\u{2FA1F}\u{30000}-\u{3347F}]`;
const COMB = String.raw`[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\u302A-\u302F\u3099-\u309A\uFE00-\uFE0F\uFE20-\uFE2F\u{16FE4}\u{16FF0}-\u{16FF1}\u{E0100}-\u{E01EF}]`;
const EM = String.raw`[\u00A9\u00AE\u203C\u2049\u2122\u2139\u2194-\u21FF\u2300-\u23FF\u2500-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]`;
const CORE = `(?!${CJK}|${EM}|[\\u0000-\\u002F\\u003A-\\u0040\\u005B-\\u0060\\u007B-\\u00BF\\u00D7\\u00F7\\u2000-\\u20CF\\u2100-\\u23FF\\u2500-\\u2BFF\\u2E00-\\u2E7F\\u3000-\\u303F\\uFE10-\\uFE1F\\uFE30-\\uFE4F\\uFF01-\\uFF0F\\uFF1A-\\uFF20\\uFF3B-\\uFF40\\uFF5B-\\uFF65\\uFFF0-\\uFFFF]).`;
const WORD_RE =
  /*#__PURE__*/
  new RegExp(
    `(?:[#*0-9]\\uFE0F?\\u20E3|${EM}(?:[\\u20E3\\uFE00-\\uFE0F\\u{1F3FB}-\\u{1F3FF}\\u{E0020}-\\u{E007F}]|\\u200d${EM})*)+|${CJK}${COMB}*|${CORE}(?:${COMB}|['\u2019]?${CORE})*`,
    'gu'
  );
type Seg = readonly [P, number, number, string];
function wordPts(rs: readonly Seg[], rev: boolean): Pt[] {
  const txt = rs.map((x) => x[3]).join('');
  const pos: number[] = rev ? [] : [0];
  for (const m of txt.matchAll(WORD_RE)) {
    pos.push(rev ? m.index : m.index + m[0].length);
  }
  if (rev) {
    pos.push(txt.length);
    pos.reverse();
  }
  const endPos = rev ? 0 : txt.length;
  if (pos.at(-1) !== endPos) pos.push(endPos);
  const last = rs.at(-1) ?? rs[0];
  return pos.map((log): Pt => {
    let acc = 0;
    for (let i = 0; i < rs.length; i += 1) {
      const [path, lo, hi, s] = rs[i];
      const end = acc + s.length;
      if (log < end) return { offset: lo + log - acc, path };
      if (log === end) {
        return i === rs.length - 1 || !rev
          ? { offset: hi, path }
          : { offset: rs[i + 1][1], path: rs[i + 1][0] };
      }
      acc = end;
    }
    return { offset: last[2], path: last[0] };
  });
}
const edgeLoc = (r: R, end: boolean, t?: QLoc, root?: OptR) =>
  resolveEdgePoint(
    r,
    end,
    TD.isPointLike(t)
      ? t.path
      : TD.isRangeLike(t)
        ? t.anchor.path
        : ((t ?? undefined) as P | N | undefined),
    root ?? getRootOpt(t)
  );
/** Returns the first text point inside `target` (or the root when omitted). */
export const pointsStart = (r: R, t?: QLoc, root?: OptR): Pt | null =>
  edgeLoc(r, false, t, root);
/** Returns the last text point inside `target` (or the root when omitted). */
export const pointsEnd = (r: R, t?: QLoc, root?: OptR): Pt | null =>
  edgeLoc(r, true, t, root);
function stepPoint(
  r: R,
  rev: boolean,
  target: QueryLocation,
  oOrR?: StepOpt
): Pt | null {
  const s = live(r);
  if (!s) return null;
  const o = U.isString(oOrR) ? { root: oOrR } : (oOrR ?? {});
  const tRoot = o.root ?? getRootOpt(target);
  const unit = o.unit ?? 'offset';
  const dist = Math.max(1, o.distance ?? 1);
  const voids = Boolean(o.voids);
  const { schema } = s;
  const withR = (pt: Pt | null): Pt | null =>
    pt ? { ...pt, ...optRoot(tRoot) } : null;
  const get = (p: P, rt?: string) => nodeGet(r, p, rt);
  const adjLeaf = (from: P) => {
    let crossed = false;
    return TD.findAdjacentNode(
      from,
      rev,
      (p) => nodesChildren(r, p, tRoot),
      (l, p) => [l, p, crossed] as const,
      (el) =>
        !voids && schema.isVoid(el.type) ? ((crossed = true), null) : undefined
    );
  };
  const range = rangesGet(r, target, undefined, tRoot);
  const origin = range
    ? TD.orderRangePoints(range.anchor, range.focus)[rev ? 0 : 1]
    : null;
  if (!origin) {
    if (TD.isPointLike(target) || TD.isRangeLike(target)) return null;
    const p = isArray(target) ? target : nodesPath(r, target as any, tRoot);
    const adj = p?.length ? adjLeaf(p) : null;
    return withR(
      adj ? { offset: rev ? adj[0].text.length : 0, path: adj[1] } : null
    );
  }
  const orig: Pt = { offset: origin.offset, path: origin.path };
  if (unit === 'offset' || unit === 'character') {
    const isChar = unit === 'character';
    return withR(
      NQ.stepTextPoint(orig, dist, rev, {
        advanceAcrossLeaves: isChar,
        enclosingBlock: (p) => NQ.enclosingBlockPath(get, schema, p, tRoot),
        findNextLeaf: adjLeaf,
        getNode: (p) => get(p, tRoot),
        stepOffset: (txt, off) => {
          const d = isChar ? graphemeStep(txt, off, !rev) : 1;
          return rev ? Math.max(0, off - d) : Math.min(txt.length, off + d);
        },
      })
    );
  }
  const isSpan = unit === 'line' || unit === 'block';
  let d = 0;
  let best: Pt | null = null;
  let cur: P | null = orig.path;
  for (let first = true; cur && d <= dist; first = false) {
    const bp = NQ.enclosingBlockPath(get, schema, cur, tRoot);
    const blk = get(bp, tRoot);
    let edgePath: P = cur;
    const runs: Seg[][] = [];
    let segs: Seg[] = [];
    const visit = (n: N, p: P) => {
      if (isTxt(n)) {
        const cmp = first ? cmpP(p, orig.path) : undefined;
        if (cmp !== undefined && (rev ? cmp > 0 : cmp < 0)) return;
        const lo = cmp === 0 && !rev ? orig.offset : 0;
        const hi = cmp === 0 && rev ? orig.offset : n.text.length;
        segs.push([
          p,
          lo,
          hi,
          isSpan ? '' : cmp === 0 ? n.text.slice(lo, hi) : n.text,
        ]);
      } else if (
        (!voids && schema.isVoid(n.type)) ||
        (p.length > bp.length && !schema.isInline(n.type))
      ) {
        if (segs.length) {
          runs.push(segs);
          segs = [];
        }
      } else n.children.forEach((ch, i) => visit(ch, [...p, i]));
    };
    if (blk) visit(blk, bp);
    if (segs.length) runs.push(segs);
    for (const rs of rev ? runs.reverse() : runs) {
      const a = rs[0];
      const b = rs.at(-1) ?? a;
      edgePath = (rev ? a : b)[0];
      const ps: Pt = { offset: a[1], path: a[0] };
      const pe: Pt = { offset: b[2], path: b[0] };
      for (const pt of isSpan
        ? !cmpPt(ps, pe)
          ? [ps]
          : rev
            ? [pe, ps]
            : [ps, pe]
        : wordPts(rs, rev)) {
        if (!d) {
          d = 1;
          if (!cmpPt(pt, orig)) continue;
        }
        if (d > dist) break;
        best = pt;
        d += 1;
      }
      if (d > dist) break;
    }
    if (d > dist) break;
    cur = adjLeaf(edgePath)?.[1] ?? null;
  }
  return withR(best);
}
/** Returns the text point immediately before `target` (respecting unit, distance, and voids). */
export const pointsBefore = (r: R, t: QueryLocation, o?: StepOpt): Pt | null =>
  stepPoint(r, true, t, o);
/** Returns the text point immediately after `target` (respecting unit, distance, and voids). */
export const pointsAfter = (r: R, t: QueryLocation, o?: StepOpt): Pt | null =>
  stepPoint(r, false, t, o);
const leafMarksOf = (leaf: N | null) => {
  if (!isTxt(leaf)) return null;
  const out = rawMarks(leaf);
  return keys(out).length ? out : null;
};
const textSel = (r: R) => {
  const s = selectionGet(r);
  return s?.kind === 'text' ? s : null;
};
const orderedEp = (r: R) => {
  const s = textSel(r);
  if (!s) return null;
  const [start, end] = TD.orderRangePoints(s.anchor, s.focus);
  return { end, root: s.root, start };
};
/** Returns the `{ anchor, focus }` pair when `reader` holds a text selection, else `null`. */
export const selectionRange = (r: R): PtRange | null => {
  const s = textSel(r);
  return s ? { anchor: s.anchor, focus: s.focus } : null;
};
/** Returns the list of `[node, path]` entries selected by a node or grid selection. */
export function selectionNodeEntries(r: R, o?: Rec): Entry[] {
  const sel = selectionGet(r);
  if (sel?.kind !== 'node' && sel?.kind !== 'grid') return [];
  const root = explicitRootOf(o) ?? explicitRootOf(sel);
  const match = U.isFunction(o?.match)
    ? (o.match as (n: N, p: P) => boolean)
    : undefined;
  return (sel.kind === 'grid' ? gridPaths(sel) : sel.paths).flatMap((p) => {
    const n = nodeGet(r, p, root);
    return n && (!match || match(n, p)) ? ([[n, p]] as const) : [];
  });
}
/** Returns all text ranges covered by the current selection (one per cell for grid selections). */
export function selectionRanges(r: R): readonly PtRange[] {
  const sel = selectionGet(r);
  if (sel?.kind === 'grid') {
    return selectionNodeEntries(r).flatMap(([, p]) => {
      const anchor = edgePointAtPath(r, false, p, sel.root);
      const focus = anchor && edgePointAtPath(r, true, p, sel.root);
      return anchor && focus ? [{ anchor, focus }] : [];
    });
  }
  const rng = selectionRange(r);
  return rng ? [rng] : [];
}
/** Returns true when `reader` has no expanded text selection. */
export const selectionIsCollapsed = (r: R): boolean => {
  const s = textSel(r);
  return !s || !cmpPt(s.anchor, s.focus);
};
/** Returns true when `reader` has an expanded text selection. */
export const selectionIsExpanded = (r: R): boolean => !selectionIsCollapsed(r);
/** Returns the node selection mode (`'block'` / `'inline'`) when in node selection, else `null`. */
export const selectionNodeMode = (r: R): string | null => {
  const sel = selectionGet(r);
  return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
};
/** Returns grid selection metadata with resolved `cellPaths`, or `null`. */
export function selectionGridCells(r: R, target?: Sel | null) {
  const sel = target !== undefined ? target : selectionGet(r);
  if (sel?.kind !== 'grid') return null;
  const paths = 'paths' in sel ? sel.paths : undefined;
  return {
    ...sel,
    cellPaths:
      isArray(paths) && paths.length ? validPaths(paths) : rectanglePaths(sel),
  };
}
/** Returns true when the text selection spans multiple top-level blocks. */
export const selectionIsAcrossBlocks = (r: R): boolean => {
  const ep = orderedEp(r);
  return Boolean(ep && ep.start.path[0] !== ep.end.path[0]);
};
const atBlockEdge = (r: R, end: boolean) => {
  const ep = orderedEp(r);
  const pt = end ? ep?.end : ep?.start;
  const edge =
    ep &&
    pt &&
    pt.path.length > 1 &&
    edgePointAtPath(r, end, pt.path.slice(0, 1), ep.root);
  return Boolean(edge && pt && !cmpPt(pt, edge));
};
/** Returns true when the start of the text selection is at the start of its enclosing top-level block. */
export const selectionIsAtBlockStart = (r: R): boolean => atBlockEdge(r, false);
/** Returns true when the end of the text selection is at the end of its enclosing top-level block. */
export const selectionIsAtBlockEnd = (r: R): boolean => atBlockEdge(r, true);
function matchTarget(r: R, t: unknown, inter: boolean): boolean {
  const ep = orderedEp(r);
  if (!ep) return false;
  if (isArray(t)) {
    return (
      (inter && (startsP(ep.start.path, t) || startsP(ep.end.path, t))) ||
      (cmpP(ep.start.path, t) <= 0 && cmpP(t, ep.end.path) <= 0)
    );
  }
  if (TD.isRangeLike(t)) {
    const [s, e] = TD.orderRangePoints(t.anchor, t.focus);
    return (
      cmpPt(ep.start, inter ? e : s) <= 0 && cmpPt(inter ? s : e, ep.end) <= 0
    );
  }
  return TD.isPointLike(t) && cmpPt(ep.start, t) <= 0 && cmpPt(t, ep.end) <= 0;
}
/** Returns true when the active text selection fully contains `target`. */
export const selectionContains = (r: R, t: unknown): boolean =>
  matchTarget(r, t, false);
/** Returns true when the active text selection intersects `target`. */
export const selectionIntersects = (r: R, t: unknown): boolean =>
  matchTarget(r, t, true);
/** Returns the active leaf marks at `reader`'s selection (or storedMarks when set). */
export function marksGet(r: R): Readonly<Rec> | null {
  const s = live(r);
  if (!s) return null;
  const sel = selectionGet(r);
  const cells = selectedCells(sel, (p, rt) => nodeGet(r, p, rt));
  if (cells) {
    let shared: Rec | undefined;
    for (const at of cells.paths) {
      for (const [leaf] of nodesEntries(r, {
        at,
        match: isTxt,
        root: cells.root,
      })) {
        if (!shared) shared = leafMarksOf(leaf) ?? {};
        else {
          for (const k of keys(shared)) {
            if (!sameValue(leaf[k], shared[k])) delete shared[k];
          }
        }
        if (!keys(shared).length) return shared;
      }
    }
    return shared ?? {};
  }
  if (s.root !== undefined && s.selection && !sel) return null;
  if (s.storedMarks !== null) return s.storedMarks;
  if (sel?.kind !== 'text') return null;
  if (cmpP(sel.anchor.path, sel.focus.path)) {
    const [a, b] = TD.orderRangePoints(sel.anchor, sel.focus);
    return leafMarksOf(
      NQ.findFirstRangeLeaf(
        nodesEntries(r, { at: sel, root: sel.root }),
        a,
        b
      ) ?? nodeGet(r, a.path, sel.root)
    );
  }
  return leafMarksOf(nodeGet(r, sel.anchor.path, sel.root));
}
const mkSlice = (content: readonly N[]): ContentSlice => ({
  content,
  openEnd: 0,
  openStart: 0,
});
function buildSlice(r: R, sel: Sel | null): ContentSlice {
  const nodes = childrenGet(r, explicitRootOf(sel));
  if (sel?.kind === 'node') {
    return mkSlice(
      sel.paths.flatMap((p) => {
        const n = getNodeAt(nodes, p);
        return n ? [cloneValue(n)] : [];
      })
    );
  }
  if (sel && (sel.kind === 'text' || !sel.kind)) {
    const { anchor, focus } = sel;
    if (cmpPt(anchor, focus)) {
      const {
        fragment: content,
        openEnd,
        openStart,
      } = extractSlice(nodes, anchor, focus, sch(r));
      return { content, openEnd, openStart };
    }
    const blk = nodes[anchor.path[0] ?? 0];
    return mkSlice(blk ? [cloneValue(blk)] : []);
  }
  return mkSlice(cloneValue(nodes));
}
/** Exports a visible `ContentSlice` (including referenced visible child roots) at `at` or the current selection. */
export function sliceExport(r: R, o?: { readonly at?: Sel }): ContentSlice {
  const s = live(r);
  if (!s) return mkSlice([]);
  const at = o?.at;
  const selection =
    at && !at.kind ? { ...at, kind: 'text' as const } : (at ?? selectionGet(r));
  const raw = (): ContentSlice => {
    const slice = buildSlice(r, selection);
    const src = s.doc.roots ?? {};
    const roots: Record<string, readonly N[]> = { ...slice.roots };
    const collect = (nodes: readonly N[]) => {
      findElement(nodes, (node) => {
        for (const k of values(node.childRoots ?? {})) {
          if (
            U.isString(k) &&
            isSafeObjectKey(k) &&
            hasOwn(src, k) &&
            !hasOwn(roots, k)
          ) {
            collect((roots[k] = cloneValue(src[k])));
          }
        }
        return null;
      });
    };
    collect(slice.content);
    return keys(roots).length ? { ...slice, roots } : slice;
  };
  const ed =
    TX_DRAFT in r
      ? s.isProjected
        ? undefined
        : (getTxDraft(r as unknown as Transaction)?.params.editor as
            | Editor
            | undefined)
      : (r as Editor);
  const hooks = ed ? facet(ed, sliceExportFacet) : [];
  return ed && hooks.length
    ? runReadHooks(hooks, ed, { selection }, raw)
    : raw();
}
/** Fits slice/fragment nodes to the allowed content model of `parent` / `parentType`. */
export function sliceFitContent(
  r: R,
  input: unknown,
  o?: { readonly parent?: E | string; readonly parentType?: string }
): readonly N[] {
  const raw: readonly N[] = isArray(input)
    ? input
    : U.isObj(input) && isArray(input.content)
      ? (input.content as readonly N[])
      : [];
  return NQ.fitNodesToParent(
    sch(r),
    raw,
    o?.parentType ??
      (U.isString(o?.parent) ? o.parent : (o?.parent?.type ?? 'root'))
  );
}
/** Extracts the visible descendant fragment for `at` (path, selection, or whole root). */
export function fragmentGet(r: R, at?: Sel | P): readonly N[] {
  const t = at ?? selectionGet(r);
  if (isArray(t)) {
    if (!t.length) return childrenGet(r);
    const n = nodeGet(r, t);
    return n ? [cloneValue(n)] : [];
  }
  return t ? buildSlice(r, t as Sel).content : childrenGet(r);
}
/** Returns the visible plain text at `at` (path, range/selection, or whole root) from `reader`. */
export function textString(
  r: R,
  at?: P | Sel | (PtRange & { readonly root?: string }) | null,
  root?: string | { readonly content?: boolean; readonly root?: string } | null
): string {
  const nr = U.isString(root) ? root : U.isObj(root) ? root.root : undefined;
  const s = live(r);
  if (!s) return '';
  if (isArray(at)) {
    return at.length
      ? NQ.collectNodeText(nodeGet(r, at, nr))
      : childrenGet(r, nr)
          .filter((n) => !isEl(n) || !(n.childRoots && s.schema.isVoid(n.type)))
          .map(NQ.collectNodeText)
          .join('');
  }
  if (TD.isRangeLike(at)) {
    const [a, b] = TD.orderRangePoints(at.anchor, at.focus);
    let out = '';
    for (const [n, p] of nodesEntries(r, { at, root: nr ?? getRootOpt(at) })) {
      if (!isTxt(n)) continue;
      const f = cmpP(p, a.path);
      const t = cmpP(p, b.path);
      if (f >= 0 && t <= 0) {
        out += n.text.slice(f ? 0 : a.offset, t ? n.text.length : b.offset);
      }
    }
    return out;
  }
  return childrenGet(r, nr).map(NQ.collectNodeText).join('\n');
}
/** Returns the compiled schema active on `reader`. */
export const schemaGet = (r: R): CompiledSchema => sch(r);
/** Returns true when `childType` is permitted inside `parentType` by `reader`'s schema. */
export const schemaCanInsert = (
  r: R,
  parentType: string,
  childType: string
): boolean => sch(r).canInsert(parentType, childType);
/** Returns true when `nodes` can be placed at the target parent/path under `reader`'s schema. */
export function schemaCanPlace(r: R, nodes: unknown, o?: Rec): boolean {
  const s = readStateOf(r);
  if (
    o &&
    o.parentType === undefined &&
    o.parent === undefined &&
    isArray(o.at) &&
    o.at.length >= 2 &&
    o.at.every(U.isNumber)
  ) {
    const rt = normalizeMappedRoot(
      U.isString(o.root)
        ? o.root
        : (s.root ?? (s.selection as { readonly root?: string } | null)?.root)
    );
    const parent = nodeGet(r, (o.at as P).slice(0, -1), rt);
    if (isEl(parent)) {
      return s.schema.canPlace(nodes, {
        ...o,
        parent,
        parentType: parent.type,
      });
    }
  }
  return s.schema.canPlace(nodes, o);
}
/** Returns true when `type` is an inline element in `reader`'s schema. */
export const schemaIsInline = (r: R, t: string): boolean => sch(r).isInline(t);
/** Returns true when `type` is a void element in `reader`'s schema. */
export const schemaIsVoid = (r: R, t: string): boolean => sch(r).isVoid(t);
/** Returns the element schema definition for `type`, if registered. */
export const schemaElement = (r: R, t: string) => sch(r).element(t);
/** Returns the schema lineage identity for `reader`. */
export const schemaIdentity = (r: R): SchemaIdentity => sch(r).identity();
/** Reads all visible document records from `reader`. */
export const recordsGet = (r: R) => live(r)?.doc.records ?? {};
/** Reads visible document metadata from `reader`. */
export const metaGet = (r: R): Readonly<Rec> => live(r)?.doc.meta ?? EMPTY_META;
/** Reads a typed `StateField` value from `reader`. */
export const fieldGet = <X>(r: R, f: { readonly initial: () => X }): X => {
  const s = live(r);
  return s?.getField ? s.getField(f) : f.initial();
};
