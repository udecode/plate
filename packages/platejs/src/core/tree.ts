import {
  cloneRecords,
  cloneValue,
  comparePoints as cmpPt,
  getNodeAt,
  getOwn,
  hasSameLeafMarks,
  pathCompare as cmpP,
  pathEquals as eqP,
  pathIsAncestor as isAnc,
  pathStartsWith as startsP,
  sameValue,
} from './clone';
import * as U from './plugin-utils';
import { resolveSelectionRoot } from './selection-root';
import * as T from './types';

export { pathCompare, pathEquals, pathIsAncestor } from './clone';
export { isElementNode, isTextNode } from './types';

type N = T.Descendant;
type E = T.ElementNode;
type Txt = T.TextNode;
type P = T.Path;
type Pt = T.Point;
type Sel = T.Selection;
type Rec = Record<string, unknown>;
type Rev = { readonly reverse?: boolean };
type Gen<X = NodeEntry> = Generator<X, void, undefined>;
type WalkOpts = {
  readonly from?: P;
  readonly pass?: (e: NodeEntry) => boolean;
  readonly reverse?: boolean;
  readonly to?: P;
};
type Span = { readonly end: number; readonly path: P; readonly start: number };
type SchemaProbe = Pick<
  import('./schema').CompiledSchema,
  'isInline' | 'isVoid'
>;
type FindRoot =
  | NodeRoot
  | {
      readonly children?: readonly N[] | (() => readonly N[]);
      readonly read?: { readonly children: () => readonly N[] };
      readonly state?: { readonly schema?: SchemaProbe };
    };
type FindQuery =
  | string
  | RegExp
  | ((
      text: string,
      entry: readonly [unknown, P]
    ) => Iterable<{ readonly end: number; readonly start: number }>);
type FindOpts = {
  readonly at?: P;
  readonly basePath?: P;
  readonly caseSensitive?: boolean;
  readonly content?: boolean;
  readonly schema?: SchemaProbe;
  readonly [key: string]: unknown;
};

/** JSON-compatible value stored in document properties and records. */
export type EditorJsonValue =
  | boolean
  | null
  | number
  | string
  | readonly EditorJsonValue[]
  | { readonly [key: string]: EditorJsonValue };
/** JSON object mapping string keys to EditorJsonValue entries. */
export type EditorJsonObject = Readonly<Record<string, EditorJsonValue>>;
/** Document records collection mapping collection names to id -> record objects. */
export type EditorDocumentRecords = Readonly<
  Record<string, Readonly<Record<string, Readonly<Rec>>>>
>;
/** ContentSlice construction and validation helpers. */
export interface ContentSlice {
  readonly content: readonly N[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: EditorDocumentRecords;
  readonly roots?: Readonly<Record<string, readonly N[]>>;
}
/** W3C-style text quote anchor capturing exact text plus surrounding prefix/suffix context. */
export interface TextQuoteAnchor {
  readonly exact?: string;
  readonly hintOffset?: number;
  readonly prefix?: string;
  readonly quote: {
    readonly exact: string;
    readonly prefix?: string;
    readonly suffix?: string;
  };
  readonly root?: RootKey;
  readonly suffix?: string;
  readonly [key: string]: unknown;
}
/** Options controlling text-quote anchor relocation. */
export interface TextQuoteRelocateOptions {
  readonly maxErrorRatio?: number;
  readonly root?: RootKey;
  readonly roots?: Readonly<Record<string, readonly N[]>>;
}
/** Result of relocating a TextQuoteAnchor back onto document nodes. */
export type TextQuoteRelocation =
  | {
      readonly confidence: number;
      readonly match: 'exact';
      readonly range: Range;
      readonly status: 'exact' | 'found';
    }
  | {
      readonly confidence: number;
      readonly distance: number;
      readonly match: 'fuzzy';
      readonly range: Range;
      readonly status: 'fuzzy';
    }
  | { readonly status: 'ambiguous' | 'orphaned' };
/** Identifier naming a secondary document root. */
export type NamedRootKey = string;
/** Canonical key of the primary document root. */
export const MAIN_ROOT_KEY = 'main';
/** Root key (`'main'` for primary root, or named root string). */
export type RootKey = string;
/** Document point optionally scoped to a named document root. */
export interface RootPoint extends Pt {
  readonly root?: RootKey;
}
/** Anchor/focus text range without selection discriminant. */
export interface Range {
  readonly anchor: RootPoint;
  readonly focus: RootPoint;
}
/** Tuple pairing a document node with its path. */
export type NodeEntry<X extends N = N> = readonly [X, P];
/** Tuple pairing a selection endpoint with its anchor or focus role. */
export type PointEntry = readonly [Pt, 'anchor' | 'focus'];
/** Union of path, point, and range document location types. */
export type Location = P | Pt | Range;
/** Node-level selection targeting one or more element paths. */
export interface NodeSelection {
  readonly anchorPath?: P;
  readonly focusPath?: P;
  readonly grid?: any;
  readonly kind: 'node';
  readonly mode?: 'block' | 'inline' | (string & {});
  readonly paths: readonly P[];
  readonly root?: RootKey;
}
/** Container object holding a `children` array of document descendants. */
export interface NodeRootLike {
  readonly children: readonly N[];
}
/** Any node or node container accepted by pure `node*` tree helpers. */
export type NodeRoot = N | NodeRootLike | readonly N[];
type RS = Range | Sel;

const { isArray } = Array;
const { entries, freeze, values } = Object;
const isEl = T.isElementNode;
const isTxt = T.isTextNode;
const isInt = (v: unknown): v is number =>
  U.isNumber(v) && Number.isInteger(v) && v >= 0;
const isSafeInt = (v: number) => Number.isSafeInteger(v) && v >= 0;
/** Returns true when `value` is a valid `ElementNode` or `TextNode`. */
export const isNode = (v: unknown): v is N => isEl(v) || isTxt(v);
/** Returns true when `value` is a list of valid `Descendant` nodes. */
export const isNodeList = (
  v: unknown,
  o?: { readonly deep?: boolean }
): v is readonly N[] =>
  isArray(v) &&
  v.every((x) =>
    o?.deep ? isTxt(x) || (isEl(x) && isNodeList(x.children, o)) : isNode(x)
  );
/** Returns true when `value` is a valid document `Path` (array of non-negative integers). */
export const pathIsPath = (v: unknown): v is P => isArray(v) && v.every(isInt);
const slices = (p: P, n: number, o?: Rev): P[] => {
  const out = Array.from({ length: n }, (_, i) => p.slice(0, i));
  return o?.reverse ? out.reverse() : out;
};
const endsDir = (a: P, b: P, d: -1 | 1) => {
  const i = a.length - 1;
  return (
    i >= 0 &&
    b.length > i &&
    (d > 0 ? a[i] > b[i] : a[i] < b[i]) &&
    eqP(a.slice(0, i), b.slice(0, i))
  );
};
const stepPath = (p: P, d: -1 | 1): P => {
  const i = p.length - 1;
  if (i < 0 || (d < 0 && !p[i])) {
    throw new RangeError(
      d < 0
        ? 'Cannot get previous path of index 0 or root []'
        : 'Cannot get next path of root []'
    );
  }
  const c = p.slice();
  c[i] += d;
  return c;
};
/** Returns all strict ancestor paths of `path`. */
export const pathAncestors = (p: P, o?: Rev): readonly P[] =>
  slices(p, p.length, o);
/** Returns the longest shared prefix path of `path` and `another`. */
export function pathCommon(a: P, b: P): P {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return a.slice(0, i);
}
/** Returns true when `a` ends at a sibling index strictly after `b` under the same parent. */
export const pathEndsAfter = (a: P, b: P) => endsDir(a, b, 1);
/** Returns true when `b` starts with `a`. */
export const pathEndsAt = (a: P, b: P) => startsP(b, a);
/** Returns true when `a` ends at a sibling index strictly before `b` under the same parent. */
export const pathEndsBefore = (a: P, b: P) => endsDir(a, b, -1);
/** Returns true when `p` has a preceding sibling (`last > 0`). */
export const pathHasPrevious = (p: P) => (p.at(-1) ?? 0) > 0;
/** Returns true when `a` sorts strictly after `b` in document order. */
export const pathIsAfter = (a: P, b: P) => cmpP(a, b) === 1;
/** Returns true when `a` sorts strictly before `b` in document order. */
export const pathIsBefore = (a: P, b: P) => cmpP(a, b) === -1;
/** Returns true when `a` is an immediate child of `b`. */
export const pathIsChild = (a: P, b: P) =>
  a.length === b.length + 1 && startsP(a, b);
/** Returns true when `a` equals or is an ancestor of `b`. */
export const pathIsCommon = (a: P, b: P) => startsP(b, a);
/** Returns true when `a` is a strict descendant of `b`. */
export const pathIsDescendant = (a: P, b: P) => isAnc(b, a);
/** Returns true when `a` is the immediate parent of `b`. */
export const pathIsParent = (a: P, b: P) => pathIsChild(b, a);
/** Returns true when `a` and `b` share the same parent and differ at their last index. */
export const pathIsSibling = (a: P, b: P) =>
  a.length > 0 &&
  a.length === b.length &&
  a.at(-1) !== b.at(-1) &&
  eqP(a.slice(0, -1), b.slice(0, -1));
/** Returns all ancestor paths of `p` including `p` itself. */
export const pathLevels = (p: P, o?: Rev) => slices(p, p.length + 1, o);
/** Returns the next sibling path after `p`. */
export const pathNext = (p: P): P => stepPath(p, 1);
/** Returns the parent path of `p`, throwing on root `[]`. */
export const pathParent = (p: P): P => {
  if (!p.length) throw new RangeError('Cannot get parent path of root []');
  return p.slice(0, -1);
};
/** Returns the previous sibling path before `p`. */
export const pathPrevious = (p: P): P => stepPath(p, -1);
/** Returns the suffix of `p` relative to ancestor path `anc`. */
export const pathRelative = (p: P, anc: P): P => {
  if (!startsP(p, anc)) {
    throw new RangeError('Path is not a descendant of ancestor');
  }
  return p.slice(anc.length);
};
/** Compares two document points (`-1`, `0`, or `1`). */
export const pointCompare = (a: Pt, b: Pt): -1 | 0 | 1 => cmpPt(a, b);
/** Returns true when `a` and `b` have identical path and offset. */
export const pointEquals = (a: Pt, b: Pt) =>
  a.offset === b.offset && eqP(a.path, b.path);
/** Returns true when `a` occurs strictly after `b`. */
export const pointIsAfter = (a: Pt, b: Pt) => cmpPt(a, b) === 1;
/** Returns true when `a` occurs strictly before `b`. */
export const pointIsBefore = (a: Pt, b: Pt) => cmpPt(a, b) === -1;
/** Returns true when `v` is a valid `{ path, offset }` point. */
export const isPoint = (v: unknown): v is Pt =>
  U.isObj(v) && isInt(v.offset) && pathIsPath(v.path);
const cmpR = (r: RS) => {
  const { anchor: a, focus: f } = r as Partial<Range>;
  return a && f ? cmpPt(a, f) : 0;
};
/** Returns true when `v` is a valid `{ anchor, focus }` range. */
export const isRange = (v: unknown): v is Range =>
  U.isObj(v) && isPoint(v.anchor) && isPoint(v.focus);
/** Returns true when `r`'s focus occurs strictly before its anchor. */
export const rangeIsBackward = (r: RS) => cmpR(r) === 1;
/** Returns true when `r`'s anchor and focus are equal (or non-range). */
export const rangeIsCollapsed = (r: RS) => !cmpR(r);
/** Returns true when `r` has distinct anchor and focus points. */
export const rangeIsExpanded = (r: RS) => Boolean(cmpR(r));
/** Returns true when `r` is not backward. */
export const rangeIsForward = (r: RS) => cmpR(r) !== 1;
/** Returns `[start, end]` points of `range` ordered by document position (or reversed). */
export const rangeEdges = (r: RS, o?: Rev): readonly [Pt, Pt] => {
  const { anchor: a, focus: f } = r as Range;
  return Boolean(o?.reverse) !== (cmpR(r) === 1) ? [f, a] : [a, f];
};
/** Returns the start point of `r` in document order. */
export const rangeStart = (r: RS): Pt => rangeEdges(r)[0];
/** Returns the end point of `r` in document order. */
export const rangeEnd = (r: RS): Pt => rangeEdges(r)[1];
/** Returns true when two ranges have equal anchor and focus points. */
export function rangeEquals<X extends RS | null>(a: X, b: X): boolean {
  if (a === b) return true;
  const ra = a as Partial<Range> | null;
  const rb = b as Partial<Range> | null;
  return Boolean(
    ra?.anchor &&
    ra.focus &&
    rb?.anchor &&
    rb.focus &&
    pointEquals(ra.anchor, rb.anchor) &&
    pointEquals(ra.focus, rb.focus)
  );
}
/** Returns true when `range` intersects `target` (path, point, or range). */
export function rangeIncludes(r: RS, t: Location | Sel): boolean {
  const [s, e] = rangeEdges(r);
  if (isRange(t)) {
    const [ts, te] = rangeEdges(t);
    return cmpPt(s, te) <= 0 && cmpPt(ts, e) <= 0;
  }
  if (isPoint(t)) return cmpPt(s, t) <= 0 && cmpPt(t, e) <= 0;
  return (
    isArray(t) &&
    (cmpP(t, s.path) >= 0 || isAnc(t, s.path)) &&
    (cmpP(t, e.path) <= 0 || isAnc(t, e.path))
  );
}
/** Returns the overlapping range between `range` and `another`, or `null`. */
export function rangeIntersection(a: RS, b: RS): Range | null {
  const [s1, e1] = rangeEdges(a);
  const [s2, e2] = rangeEdges(b);
  const anchor = cmpPt(s1, s2) >= 0 ? s1 : s2;
  const focus = cmpPt(e1, e2) <= 0 ? e1 : e2;
  return cmpPt(anchor, focus) > 0 ? null : { anchor, focus };
}
/** Yields `[anchor, 'anchor']` and `[focus, 'focus']` entries for `range`. */
export function* rangePoints(r: RS): Gen<PointEntry> {
  const { anchor: a, focus: f } = r as Partial<Range>;
  if (a && f) {
    yield [a, 'anchor'];
    yield [f, 'focus'];
  }
}
/** Returns true when `range` completely contains `target`. */
export function rangeSurrounds(a: RS, b: RS): boolean {
  const [s1, e1] = rangeEdges(a);
  const [s2, e2] = rangeEdges(b);
  return cmpPt(s1, s2) <= 0 && cmpPt(e2, e1) <= 0;
}
const matchProps = (n: Rec, props: Rec, skip: string) =>
  entries(props).every(([k, v]) => k === skip || n[k] === v);
/** Returns true when `value` is an array of `ElementNode` items. */
export const isElementList = (v: unknown): v is readonly E[] =>
  isArray(v) && v.every(isEl);
/** Returns true when `value` is an `ElementNode` whose `type` equals `type`. */
export const isElementType = <X extends string>(
  v: unknown,
  t: X
): v is E & { readonly type: X } => isEl(v) && v.type === t;
/** Returns true when every non-`children` property in `props` strictly matches `element`. */
export const elementMatches = (el: E, props: Partial<E>) =>
  matchProps(el, props, 'children');
/** Returns true when two text nodes have identical marks (and text unless `loose`). */
export const textEquals = (a: Txt, b: Txt, o?: { readonly loose?: boolean }) =>
  (Boolean(o?.loose) || a.text === b.text) && hasSameLeafMarks(a, b);
/** Returns true when `value` is an array of `TextNode` items. */
export const isTextList = (v: unknown): v is readonly Txt[] =>
  isArray(v) && v.every(isTxt);
/** Returns true when every non-`text` property in `props` strictly matches `text`. */
export const textMatches = (t: Txt, props: Partial<Txt>) =>
  matchProps(t, props, 'text');
function childrenOf(root: unknown): readonly N[] {
  if (isArray(root)) return root;
  if (!U.isObj(root)) return [];
  const r = (root as { readonly read?: { readonly children?: unknown } }).read;
  if (r != null && U.isFunction(r.children)) {
    return r.children() as readonly N[];
  }
  return U.isFunction(root.children)
    ? (root.children() as readonly N[])
    : isArray(root.children)
      ? root.children
      : [];
}
/** Returns the descendant at `path` inside `root`, or `undefined` if missing. */
export const nodeAt = (root: NodeRoot, p: P): N | undefined =>
  p.length
    ? (getNodeAt(childrenOf(root), p) ?? undefined)
    : !isArray(root) && isNode(root)
      ? root
      : undefined;
const needNode = (root: NodeRoot, p: P): N => {
  const n = nodeAt(root, p);
  if (n) return n;
  throw new RangeError(
    p.length
      ? `Cannot find descendant at path [${p.join(',')}]`
      : 'Cannot get root container as Descendant at empty path []'
  );
};
const needKind = <X extends N>(
  root: NodeRoot,
  p: P,
  chk: (n: N) => n is X,
  label: string
): X => {
  const n = needNode(root, p);
  if (!chk(n)) U.failType(`Node at [${p.join(',')}] is not a${label}`);
  return n;
};
/** Returns the child of `node` at `index`, throwing when out of bounds. */
export const nodeChild = (node: N | NodeRootLike, i: number): N => {
  const n = childrenOf(node)[i];
  if (!n) throw new RangeError(`No child at index ${i}`);
  return n;
};
/** Iterates direct `[child, path]` entries of the node at `path` inside `root`. */
export function* nodeChildren(root: NodeRoot, p: P, o?: Rev): Gen {
  const kids = childrenOf(p.length ? needNode(root, p) : root);
  const d = o?.reverse ? -1 : 1;
  for (
    let i = o?.reverse ? kids.length - 1 : 0;
    i >= 0 && i < kids.length;
    i += d
  ) {
    yield [kids[i], [...p, i]];
  }
}
/** Iterates `[node, path]` entries in `root` in pre-order (or reverse). */
export function* nodeNodes(root: NodeRoot, o?: WalkOpts): Gen {
  function* walk(nodes: readonly N[], pre: P): Gen {
    const d = o?.reverse ? -1 : 1;
    for (
      let i = o?.reverse ? nodes.length - 1 : 0;
      i >= 0 && i < nodes.length;
      i += d
    ) {
      const n = nodes[i];
      const p = [...pre, i];
      if (o?.from && cmpP(p, o.from) < 0 && !isAnc(p, o.from)) continue;
      if (o?.to && cmpP(p, o.to) > 0) {
        if (!o.reverse) return;
        continue;
      }
      yield [n, p];
      if (isEl(n) && !o?.pass?.([n, p])) yield* walk(n.children, p);
    }
  }
  if (!isArray(root) && isNode(root)) {
    yield [root, []];
    if (isEl(root) && !o?.pass?.([root, []])) yield* walk(root.children, []);
    return;
  }
  yield* walk(childrenOf(root), []);
}
function* filterGen<X extends N>(
  it: Gen,
  keep: (n: N) => n is X
): Gen<NodeEntry<X>> {
  for (const e of it) if (keep(e[0])) yield e as NodeEntry<X>;
}
function* walkPaths<X extends N>(
  root: NodeRoot,
  paths: readonly P[],
  keep?: (n: N) => n is X
): Gen<NodeEntry<X>> {
  for (const p of paths) {
    const n = nodeAt(root, p);
    if (n && (!keep || keep(n))) yield [n as X, p];
  }
}
/** Iterates all descendant `[node, path]` entries strictly below `root`. */
export const nodeDescendants = (root: NodeRoot): Gen =>
  nodeNodes(childrenOf(root));
/** Iterates all `ElementNode` entries in `root`. */
export const nodeElements = (root: NodeRoot, o?: WalkOpts): Gen<NodeEntry<E>> =>
  filterGen(nodeNodes(root, o), isEl);
/** Iterates all `TextNode` entries in `root`. */
export const nodeTexts = (
  root: NodeRoot,
  o?: Pick<WalkOpts, 'from' | 'to'>
): Gen<NodeEntry<Txt>> => filterGen(nodeNodes(childrenOf(root), o), isTxt);
function edgeLeaf(root: NodeRoot, path: P, last: boolean): NodeEntry<Txt> {
  let cur: NodeRoot = path.length ? needNode(root, path) : root;
  const out = [...path];
  while (isArray(cur) || !isTxt(cur)) {
    const kids = childrenOf(cur);
    if (!kids.length) {
      throw new RangeError(`Node at [${out.join(',')}] has no children`);
    }
    const i = last ? kids.length - 1 : 0;
    cur = kids[i];
    out.push(i);
  }
  return [cur, out];
}
/** Returns the first `[TextNode, Path]` entry inside `path`. */
export const nodeFirst = (root: NodeRoot, p: P = []): NodeEntry<Txt> =>
  edgeLeaf(root, p, false);
/** Returns the last `[TextNode, Path]` entry inside `path`. */
export const nodeLast = (root: NodeRoot, p: P = []): NodeEntry<Txt> =>
  edgeLeaf(root, p, true);
/** Returns true when a descendant exists at `path` inside `root`. */
export const nodeHas = (root: NodeRoot, p: P) =>
  !p.length || getNodeAt(childrenOf(root), p) !== null;
/** Returns the `TextNode` at `path`, throwing if missing or not a text node. */
export const nodeLeaf = (root: NodeRoot, p: P): Txt =>
  needKind(root, p, isTxt, ' TextNode');
/** Concatenates all plain text within a node or node container. */
export const nodeText = (n: NodeRoot): string =>
  !isArray(n) && isTxt(n) ? n.text : childrenOf(n).map(nodeText).join('');
/** Returns a shallow copy of `node` without its content field (`children` or `text`). */
export function nodeExtractProps(n: N): Readonly<Rec> {
  if (isEl(n)) {
    const { children: _c, ...props } = n;
    return props;
  }
  const { text: _t, ...props } = n;
  return props;
}
/** Returns true when `node` satisfies a predicate or partial property record. */
export const nodeMatches = (
  n: N,
  m: ((n: N, p: P) => boolean) | Partial<E> | Partial<Txt>,
  p: P = []
): boolean =>
  U.isFunction(m)
    ? m(n, p)
    : isEl(n)
      ? elementMatches(n, m)
      : textMatches(n, m);
/** Returns the `Descendant` at `path`, throwing if missing. */
export const nodeDescendant = (root: NodeRoot, p: P): N => needNode(root, p);
/** Returns the `ElementNode` at `path`, throwing if missing or a text leaf. */
export const nodeAncestor = (root: NodeRoot, p: P): E =>
  needKind(root, p, isEl, 'n ElementNode');
/** Returns the parent `ElementNode` of `path` inside `root`. */
export const nodeParent = (root: NodeRoot, p: P): E =>
  nodeAncestor(root, pathParent(p));
/** Returns the common ancestor `[Descendant, Path]` of `path` and `another`. */
export const nodeCommon = (root: NodeRoot, a: P, b: P): NodeEntry => {
  const p = pathCommon(a, b);
  return [needNode(root, p), p];
};
/** Iterates ancestor `[ElementNode, Path]` entries strictly above `path`. */
export const nodeAncestors = (
  root: NodeRoot,
  p: P,
  o?: Rev
): Gen<NodeEntry<E>> => walkPaths(root, pathAncestors(p, o), isEl);
/** Iterates `[Descendant, Path]` entries from root down to `path` (or reversed). */
export const nodeLevels = (root: NodeRoot, p: P, o?: Rev): Gen =>
  walkPaths(root, pathLevels(p, o));
/** Extracts the cloned sub-tree fragment covered by `range` inside `root`. */
export function nodeFragment(root: NodeRoot, range: Range): N[] {
  const [s, e] = rangeEdges(range);
  const slice = (nodes: readonly N[], pre: P): N[] => {
    const out: N[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...pre, i];
      const cs = cmpP(p, s.path);
      const ce = cmpP(p, e.path);
      const inS = isAnc(p, s.path);
      const inE = isAnc(p, e.path);
      if (cs < 0 && !inS) continue;
      if (ce > 0 && !inE) break;
      out.push(
        isTxt(n)
          ? {
              ...n,
              text: n.text.slice(
                cs ? 0 : s.offset,
                ce ? n.text.length : e.offset
              ),
            }
          : inS || inE
            ? { ...n, children: slice(n.children, p) }
            : n
      );
    }
    return out;
  };
  return slice(childrenOf(root), []);
}
function flattenLeaves(leaves: Iterable<NodeEntry<Txt>>) {
  let text = '';
  const spans: Span[] = [];
  for (const [leaf, path] of leaves) {
    const start = text.length;
    text += leaf.text;
    spans.push({ end: text.length, path, start });
  }
  return { spans, text };
}
const spanPt = (
  spans: readonly Span[],
  off: number,
  m: 0 | 1 | 2
): Pt | null => {
  const s = spans.find((x) =>
    m === 0
      ? off >= x.start && off < x.end
      : m === 1
        ? off > x.start && off <= x.end
        : off >= x.start && off <= x.end
  );
  return s ? { offset: off - s.start, path: s.path } : null;
};
/** Finds text match ranges inside a node, editor, or transaction root. */
export function nodeFindTextRanges(
  root: FindRoot,
  query: FindQuery,
  o?: FindOpts
): Range[] {
  const out: Range[] = [];
  const re =
    query instanceof RegExp
      ? new RegExp(
          query.source,
          query.flags.includes('g') ? query.flags : `${query.flags}g`
        )
      : U.isString(query) && query
        ? new RegExp(
            query.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&'),
            o?.caseSensitive === false ? 'giu' : 'gu'
          )
        : null;
  const emit = (
    leaves: Array<NodeEntry<Txt>>,
    owner: readonly [unknown, P]
  ) => {
    if (!leaves.length) return;
    const { spans, text } = flattenLeaves(leaves);
    leaves.length = 0;
    const push = (a: number, b: number) => {
      const anchor = spanPt(spans, a, 0);
      const focus = anchor && spanPt(spans, b, 1);
      if (anchor && focus) out.push({ anchor, focus });
    };
    if (re) {
      for (const m of text.matchAll(re)) {
        if (m[0].length && m.index !== undefined) {
          push(m.index, m.index + m[0].length);
        }
      }
    } else if (U.isFunction(query)) {
      for (const m of query(text, owner)) {
        if (
          isInt(m.start) &&
          Number.isInteger(m.end) &&
          m.end > m.start &&
          m.end <= text.length
        ) {
          push(m.start, m.end);
        }
      }
    }
  };
  const schema =
    o?.schema ??
    (!isNode(root) && U.isObj(root) && 'state' in root
      ? (root as { state?: { schema?: SchemaProbe } }).state?.schema
      : undefined);
  const hidden = (n: N) =>
    Boolean(
      o?.content &&
      isArray(n.authored) &&
      n.authored.some((m) => m?.kind === 'delete')
    );
  const visit = (node: unknown, path: P) => {
    if (!U.isObj(node)) return;
    if (isTxt(node)) {
      if (!hidden(node)) emit([[node, path]], [node, path]);
      return;
    }
    if (isEl(node) && (hidden(node) || schema?.isVoid(node.type))) return;
    const leaves: Array<NodeEntry<Txt>> = [];
    const owner: readonly [unknown, P] = [node, path];
    const collect = (kids: readonly N[], pre: P) => {
      kids.forEach((c, i) => {
        const at = [...pre, i];
        if (hidden(c)) return;
        if (isTxt(c)) leaves.push([c, at]);
        else if (schema?.isInline(c.type) && !schema.isVoid(c.type)) {
          collect(c.children, at);
        } else {
          emit(leaves, owner);
          visit(c, at);
        }
      });
    };
    collect(childrenOf(node), path);
    emit(leaves, owner);
  };
  const base = o?.basePath ?? [];
  const at = o?.at;
  visit(
    at?.length ? needNode(root as NodeRoot, at) : root,
    at ? [...base, ...at] : base
  );
  return out;
}
const FROZEN = new WeakSet<object>();
function deepFreeze<X>(v: X): X {
  if (!U.isObj(v) || Object.isFrozen(v)) return v;
  for (const x of isArray(v) ? v : values(v)) deepFreeze(x);
  return freeze(v);
}
/** Constructs a validated, frozen `ContentSlice` from a plain JSON-compatible input object. */
export function contentSliceFromJSON(input: {
  readonly content: readonly N[];
  readonly openEnd?: number;
  readonly openStart?: number;
  readonly records?: EditorDocumentRecords;
  readonly roots?: Readonly<Record<string, readonly N[]>>;
}): ContentSlice {
  if (FROZEN.has(input)) return input as ContentSlice;
  const openStart = input.openStart ?? 0;
  const openEnd = input.openEnd ?? 0;
  if (!isSafeInt(openStart) || !isSafeInt(openEnd)) {
    U.failErr('Content slice open depths must be non-negative integers.');
  }
  const slice = freeze({
    content: deepFreeze(cloneValue(input.content)),
    openEnd,
    openStart,
    ...(input.records !== undefined
      ? { records: deepFreeze(cloneRecords(input.records)) }
      : {}),
    ...(input.roots !== undefined
      ? { roots: deepFreeze(cloneValue(input.roots)) }
      : {}),
  });
  FROZEN.add(slice);
  return slice;
}
/** Returns true when `value` has the structural shape of a `ContentSlice`. */
export const isContentSlice = (v: unknown): v is ContentSlice =>
  U.isObj(v) &&
  isArray(v.content) &&
  U.isNumber(v.openStart) &&
  U.isNumber(v.openEnd);
export const ContentSlice = {
  closed: (
    content: readonly N[],
    o?: {
      readonly records?: EditorDocumentRecords;
      readonly roots?: Readonly<Record<string, readonly N[]>>;
    }
  ): ContentSlice =>
    contentSliceFromJSON({ content, openEnd: 0, openStart: 0, ...o }),
  fromJSON: contentSliceFromJSON,
  isContentSlice,
} as const;
/** Captures a TextQuoteAnchor for `range` inside `nodes`. */
export function captureTextQuoteAnchorInNodes(
  nodes: readonly N[],
  range: Range,
  o?: {
    readonly contextLength?: number;
    readonly roots?: Readonly<Record<string, readonly N[]>>;
    readonly schema?: unknown;
  }
): TextQuoteAnchor | null {
  const ctx = Math.max(0, o?.contextLength ?? 32);
  const rn = resolveSelectionRoot(range);
  const { spans, text } = flattenLeaves(
    nodeTexts((rn && rn !== 'main' ? getOwn(o?.roots, rn) : undefined) ?? nodes)
  );
  const [s, e] = rangeEdges(range);
  const toOff = (pt: Pt) => {
    const sp = spans.find((x) => eqP(x.path, pt.path));
    return sp ? Math.min(sp.end, sp.start + Math.max(0, pt.offset)) : null;
  };
  const a = toOff(s);
  const b = toOff(e);
  if (a === null || b === null || b < a) return null;
  const exact = text.slice(a, b);
  const prefix = text.slice(Math.max(0, a - ctx), a);
  const suffix = text.slice(b, Math.min(text.length, b + ctx));
  return freeze({
    exact,
    hintOffset: a,
    prefix,
    quote: { exact, prefix, suffix },
    ...(rn && rn !== 'main' ? { root: rn } : {}),
    suffix,
  });
}
const quoteCtx = (
  t: string,
  s: number,
  e: number,
  pre: string,
  suf: string,
  h: unknown
) => {
  const pt = pre.slice(-8);
  const sh = suf.slice(0, 8);
  const has = (x: string, at: number) =>
    Boolean(x) && at >= 0 && t.startsWith(x, at);
  return (
    (has(pre, s - pre.length) ? 2 : has(pt, s - pt.length) ? 1 : 0) +
    (has(suf, e) ? 2 : has(sh, e) ? 1 : 0) +
    (U.isNumber(h) ? 1 / (1 + Math.abs(s - h)) : 0)
  );
};
const lev = (a: string, b: string, lim: number) => {
  const [m, n] = [a.length, b.length];
  if (Math.abs(m - n) > lim) return lim + 1;
  let [p, c] = [new Int32Array(n + 1), new Int32Array(n + 1)];
  for (let j = 0; j <= n; j += 1) p[j] = j;
  for (let i = 1; i <= m; i += 1) {
    c[0] = i;
    let lo = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const sub = p[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1);
      const v = Math.min(p[j] + 1, c[j - 1] + 1, sub);
      c[j] = v;
      if (v < lo) lo = v;
    }
    if (lo > lim) return lim + 1;
    [p, c] = [c, p];
  }
  return p[n];
};
type FuzzyCand = { d: number; e: number; ld: number; s: number; sc: number };
const cmpFuzzy = (a: FuzzyCand, b: FuzzyCand) => a.d - b.d || b.sc - a.sc;
const pickBestFuzzy = (list: readonly FuzzyCand[]) => {
  if (!list.length) return null;
  let best = list[0];
  let tied = 1;
  for (let i = 1; i < list.length; i += 1) {
    const cmp = cmpFuzzy(list[i], best);
    if (cmp < 0) [best, tied] = [list[i], 1];
    else if (cmp === 0) tied += 1;
  }
  return tied > 1 ? 'ambiguous' : { dist: best.d, end: best.e, start: best.s };
};
function fuzzyLocateTextQuote(
  t: string,
  q: string,
  pre: string,
  suf: string,
  h: unknown,
  lim: number
) {
  const m = q.length;
  // Prefer exact prefix+suffix spans so inner edits never split word boundaries.
  if (pre && suf) {
    const hits: FuzzyCand[] = [];
    for (let p = t.indexOf(pre); p !== -1; p = t.indexOf(pre, p + 1)) {
      const s = p + pre.length;
      const hi = Math.min(t.length - suf.length, s + m + lim);
      for (let e = Math.max(s + 1, s + m - lim); e <= hi; e += 1) {
        if (!t.startsWith(suf, e)) continue;
        const d = lev(q, t.slice(s, e), lim);
        if (d <= lim) {
          const sc = U.isNumber(h) ? 1 / (1 + Math.abs(s - h)) : 0;
          hits.push({ d, e, ld: Math.abs(e - s - m), s, sc });
        }
      }
    }
    if (hits.length) return pickBestFuzzy(hits);
  }
  const wins: Array<readonly [number, number]> = [];
  if (m * t.length <= 2_000_000) wins.push([0, t.length]);
  else {
    const r = Math.max(4000, m * 4);
    const cs: number[] = U.isNumber(h) ? [h] : [];
    const scan = (nd: string, sh: number, cap: number) => {
      for (let p = nd ? t.indexOf(nd) : -1; p !== -1 && cs.length < cap;) {
        cs.push(p + sh);
        p = t.indexOf(nd, p + 1);
      }
    };
    scan(pre, pre.length, 16);
    scan(suf, 0, 32);
    for (const c of (cs.length ? cs : [0]).sort((a, b) => a - b)) {
      const ws = Math.max(0, Math.floor(c) - r);
      const we = Math.min(t.length, Math.floor(c) + r);
      const pv = wins.at(-1);
      if (pv && ws <= pv[1]) {
        wins[wins.length - 1] = [pv[0], Math.max(pv[1], we)];
      } else wins.push([ws, we]);
    }
  }
  const cl: FuzzyCand[] = [];
  const c0 = q.charCodeAt(0);
  const mk = () => new Int32Array(m + 1);
  let [pc, cc, ps, cs] = [mk(), mk(), mk(), mk()];
  for (const [ws, we] of wins) {
    for (let i = 0; i <= m; i += 1) [pc[i], ps[i]] = [i, 0];
    for (let j = 1; j <= we - ws; j += 1) {
      const ch = t.charCodeAt(ws + j - 1);
      [cc[0], cs[0]] = [0, j];
      const atPre =
        pre.length > 0 &&
        ws + j >= pre.length &&
        t.startsWith(pre, ws + j - pre.length);
      for (let i = 1; i <= m; i += 1) {
        const eq = q.charCodeAt(i - 1) === ch;
        const sub = pc[i - 1] + (eq ? 0 : 1);
        const del = cc[i - 1] + 1;
        const ins = pc[i] + 1;
        const pDel =
          i === 1 && !eq && sub === del && ((ch === 32 && c0 !== 32) || atPre);
        if (!pDel && sub <= del && sub <= ins) {
          [cc[i], cs[i]] = [sub, ps[i - 1]];
        } else if (del <= ins) [cc[i], cs[i]] = [del, cs[i - 1]];
        else [cc[i], cs[i]] = [ins, ps[i]];
      }
      const [d, s, e] = [cc[m], ws + cs[m], ws + j];
      if (d <= lim && e > s) {
        const sc = quoteCtx(t, s, e, pre, suf, h);
        const cand = { d, e, ld: Math.abs(e - s - m), s, sc };
        const last = cl.at(-1);
        if (last && s < last.e) {
          if ((cmpFuzzy(cand, last) || cand.ld - last.ld) < 0) {
            cl[cl.length - 1] = cand;
          }
        } else cl.push(cand);
      }
      [pc, cc, ps, cs] = [cc, pc, cs, ps];
    }
  }
  return pickBestFuzzy(cl);
}
/** Relocates a TextQuoteAnchor back to a Range inside `nodes`. */
export function relocateTextQuoteAnchorInNodes(
  nodes: readonly N[],
  anchor: TextQuoteAnchor,
  o?: TextQuoteRelocateOptions
): TextQuoteRelocation {
  const ORPHAN: TextQuoteRelocation = { status: 'orphaned' };
  const AMBIG: TextQuoteRelocation = { status: 'ambiguous' };
  const rawRoot =
    o?.root ?? (U.isString(anchor.root) ? anchor.root : undefined);
  const targetRoot = rawRoot && rawRoot !== 'main' ? rawRoot : undefined;
  const targetNodes =
    (targetRoot ? getOwn(o?.roots, targetRoot) : undefined) ?? nodes;
  const { spans, text } = flattenLeaves(nodeTexts(targetNodes));
  const q = U.isObj(anchor.quote) ? anchor.quote : undefined;
  const exact =
    anchor.exact ?? (U.isString(anchor.quote) ? anchor.quote : q?.exact) ?? '';
  const pre = anchor.prefix ?? q?.prefix ?? '';
  const suf = anchor.suffix ?? q?.suffix ?? '';
  if (!exact) return ORPHAN;
  const toRange = (sPos: number, ePos: number): Range | null => {
    const a = spanPt(spans, sPos, 0);
    const f = a && spanPt(spans, ePos, 1);
    if (!a || !f) return null;
    return targetRoot
      ? {
          anchor: { ...a, root: targetRoot },
          focus: { ...f, root: targetRoot },
        }
      : { anchor: a, focus: f };
  };
  let [count, best, bestSc, tied] = [0, -1, -1, 0];
  for (let p = text.indexOf(exact); p !== -1; p = text.indexOf(exact, p + 1)) {
    count += 1;
    const sc = quoteCtx(text, p, p + exact.length, pre, suf, anchor.hintOffset);
    if (sc > bestSc) [bestSc, best, tied] = [sc, p, 1];
    else if (sc === bestSc) tied += 1;
  }
  if (!count) {
    const ratio =
      typeof o?.maxErrorRatio === 'number' && Number.isFinite(o.maxErrorRatio)
        ? Math.max(0, o.maxErrorRatio)
        : 0.25;
    const maxDist = ratio > 0 ? Math.floor(exact.length * ratio) : 0;
    if (maxDist < 1 || (exact.length < 4 && o?.maxErrorRatio === undefined)) {
      return ORPHAN;
    }
    const fz = fuzzyLocateTextQuote(
      text,
      exact,
      pre,
      suf,
      anchor.hintOffset,
      maxDist
    );
    if (fz === 'ambiguous') return AMBIG;
    const range = fz ? toRange(fz.start, fz.end) : null;
    return range && fz
      ? {
          confidence: Math.max(0, 1 - fz.dist / exact.length),
          distance: fz.dist,
          match: 'fuzzy',
          range,
          status: 'fuzzy',
        }
      : ORPHAN;
  }
  if (count > 1 && (!bestSc || tied > 1)) return AMBIG;
  const range = toRange(best, best + exact.length);
  return range
    ? {
        confidence: count === 1 ? 1 : Math.min(1, bestSc / 5),
        match: 'exact',
        range,
        status: 'found',
      }
    : ORPHAN;
}
/** Returns true when `value` is a `GridSelection`. */
export const isGridSelection = (
  v: unknown
): v is Extract<Sel, { kind: 'grid' }> => U.isObj(v) && v.kind === 'grid';
/** Returns true when `value` is a `MultiRangeSelection`. */
export const isMultiRangeSelection = (
  v: unknown
): v is Extract<Sel, { kind: 'multi-range' }> =>
  U.isObj(v) && v.kind === 'multi-range';
/** Returns true when `value` is a `NodeSelection`. */
export const isNodeSelection = (v: unknown): v is NodeSelection =>
  U.isObj(v) && v.kind === 'node';
/** Returns true when `value` is a `RecordSelection`. */
export const isRecordSelection = (
  v: unknown
): v is Extract<Sel, { kind: 'record' }> => U.isObj(v) && v.kind === 'record';
/** Returns true when `value` is a `TextSelection`. */
export const isTextSelection = (
  v: unknown
): v is Extract<Sel, { kind: 'text' }> => U.isObj(v) && v.kind === 'text';
/** Returns true when `value` is a range-bearing selection (`anchor` and `focus`). */
export const isRangeSelection = (
  v: unknown
): v is Extract<Sel, { readonly anchor: Pt; readonly focus: Pt }> =>
  U.isObj(v) && isRange(v) && (v.kind === 'text' || v.kind === undefined);
/** Compares two selection values for structural equality. */
export const selectionEquals = (
  a: RS | null | undefined,
  b: RS | null | undefined
): boolean => sameValue(a, b);
/** Creates a plain anchor/focus range selection from `range`. */
export const selectionText = (
  r: Range,
  o?: { readonly root?: RootKey }
): Range => ({
  anchor: r.anchor,
  focus: r.focus,
  ...(o?.root !== undefined ? { root: o.root } : {}),
});
/** Returns true when `value` is any valid Plate `Selection`. */
export function isSelection(v: unknown): v is Sel {
  if (!U.isObj(v)) return false;
  if (v.kind === 'node') return isArray(v.paths);
  if (v.kind === 'grid') return isArray(v.tablePath);
  if (v.kind === 'record') return U.isString(v.collection) && isArray(v.ids);
  if (v.kind === 'multi-range') {
    return isArray(v.ranges) && v.ranges.every(isRange);
  }
  return (v.kind === 'text' || v.kind === undefined) && isRange(v);
}
/** Returns true when a text or multi-range selection is collapsed. */
export const isSelectionCollapsed = (s: Sel | null): boolean =>
  s?.kind === 'text'
    ? rangeIsCollapsed(s)
    : s?.kind === 'multi-range' && s.ranges.every(rangeIsCollapsed);
/** Returns the explicit root name attached to `selection`, if any. */
export const selectionRoot = (s: RS | null | undefined): string | undefined =>
  resolveSelectionRoot(s);
/** Builds a validated `GridSelection` between two cell paths in the same table. */
export function selectionGrid(input: {
  readonly anchorCellPath: P;
  readonly focusCellPath: P;
  readonly root?: RootKey;
}): T.GridSelection {
  const { anchorCellPath: a, focusCellPath: f, root } = input;
  const tablePath = isArray(a) ? a.slice(0, -2) : [];
  if (
    !isArray(a) ||
    !isArray(f) ||
    a.length < 3 ||
    f.length !== a.length ||
    !eqP(tablePath, f.slice(0, -2))
  ) {
    throw new Error(
      'Grid cell selection endpoints must share one owning grid path.'
    );
  }
  return {
    anchorCell: [a.at(-2) ?? 0, a.at(-1) ?? 0],
    anchorCellPath: a,
    focusCell: [f.at(-2) ?? 0, f.at(-1) ?? 0],
    focusCellPath: f,
    kind: 'grid',
    ...(root !== undefined ? { root } : {}),
    tablePath,
  };
}
type SelNodeOpts = {
  readonly at?: any;
  readonly match?: (n: N, p: P) => boolean;
  readonly mode?: string;
  readonly [k: string]: unknown;
};
/** Constructs a `NodeSelection` from node paths, or filters node entries in a root container. */
export function selectionNodes(
  paths: readonly P[],
  o?: {
    readonly anchorPath?: P;
    readonly focusPath?: P;
    readonly mode?: 'block' | 'inline' | (string & {});
    readonly root?: RootKey;
  }
): NodeSelection;
export function selectionNodes(
  root: NodeRoot,
  s?: RS | SelNodeOpts | null,
  o?: SelNodeOpts
): NodeEntry[];
export function selectionNodes(
  x: readonly P[] | NodeRoot,
  s?: any,
  o?: any
): any {
  if (isArray(x) && (!x.length || isArray(x[0]))) {
    const { anchorPath, focusPath, mode, root } = s ?? {};
    return {
      kind: 'node' as const,
      ...(anchorPath !== undefined ? { anchorPath } : {}),
      ...(focusPath !== undefined ? { focusPath } : {}),
      ...(mode !== undefined ? { mode } : {}),
      paths: x as readonly P[],
      ...(root !== undefined ? { root } : {}),
    } satisfies NodeSelection;
  }
  const match = (
    o ?? (U.isObj(s) && ('match' in s || 'mode' in s) ? s : undefined)
  )?.match as ((n: N, p: P) => boolean) | undefined;
  return [...nodeNodes(childrenOf(x))].filter(
    (e) => !match || match(e[0], e[1])
  );
}
