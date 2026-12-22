import {
  comparePoints,
  getNodeAt,
  hasSameLeafMarks,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
} from './clone';
import { isFunction, isNumber, isObj } from './plugin-utils';
import type { Location, NodeEntry, PointEntry, Range } from './tree-api';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextNode,
} from './types';

export { isElementNode, isTextNode, pathCompare, pathIsAncestor };

/** Container object holding a `children` array of document descendants. */
export interface NodeRootLike {
  readonly children: readonly Descendant[];
}

/** Any node or node container accepted by pure `node*` tree helpers. */
export type NodeRoot = Descendant | NodeRootLike | readonly Descendant[];

const isNonNegInt = (v: unknown): v is number =>
  isNumber(v) && Number.isInteger(v) && v >= 0;

/** Returns true when `value` is a valid `ElementNode` or `TextNode`. */
export const isNode = (v: unknown): v is Descendant =>
  isElementNode(v) || isTextNode(v);

/** Returns true when `value` is a valid document `Path` (array of non-negative integers). */
export const pathIsPath = (v: unknown): v is Path =>
  Array.isArray(v) && v.every(isNonNegInt);

const pathSlices = (
  path: Path,
  max: number,
  opts?: { readonly reverse?: boolean }
): Path[] => {
  const out = Array.from({ length: max }, (_, i) => path.slice(0, i));
  return opts?.reverse ? out.reverse() : out;
};

const endsDir = (a: Path, b: Path, dir: -1 | 1): boolean => {
  const i = a.length - 1;
  return (
    i >= 0 &&
    b.length > i &&
    (dir === 1 ? a[i] > b[i] : a[i] < b[i]) &&
    pathEquals(a.slice(0, i), b.slice(0, i))
  );
};

const stepPath = (path: Path, delta: -1 | 1): Path => {
  const last = path.length - 1;
  if (last < 0 || (delta < 0 && path[last] === 0)) {
    throw new RangeError(
      delta < 0
        ? 'Cannot get previous path of index 0 or root []'
        : 'Cannot get next path of root []'
    );
  }
  const copy = path.slice();
  copy[last] += delta;
  return copy;
};

/** Returns all strict ancestor paths of `path`. */
export const pathAncestors = (
  path: Path,
  options?: { readonly reverse?: boolean }
): readonly Path[] => pathSlices(path, path.length, options);

/** Returns the longest shared prefix path of `path` and `another`. */
export function pathCommon(path: Path, another: Path): Path {
  let i = 0;
  while (i < path.length && i < another.length && path[i] === another[i]) {
    i += 1;
  }
  return path.slice(0, i);
}

/** Returns true when `a` ends at a sibling index strictly after `b` under the same parent. */
export const pathEndsAfter = (a: Path, b: Path) => endsDir(a, b, 1);
/** Returns true when `b` starts with `a`. */
export const pathEndsAt = (a: Path, b: Path) => pathStartsWith(b, a);
/** Returns true when `a` ends at a sibling index strictly before `b` under the same parent. */
export const pathEndsBefore = (a: Path, b: Path) => endsDir(a, b, -1);
/** Returns true when `p` has a preceding sibling (`last > 0`). */
export const pathHasPrevious = (p: Path) => (p.at(-1) ?? 0) > 0;
/** Returns true when `a` sorts strictly after `b` in document order. */
export const pathIsAfter = (a: Path, b: Path) => pathCompare(a, b) === 1;
/** Returns true when `a` sorts strictly before `b` in document order. */
export const pathIsBefore = (a: Path, b: Path) => pathCompare(a, b) === -1;
/** Returns true when `a` is an immediate child of `b`. */
export const pathIsChild = (a: Path, b: Path) =>
  a.length === b.length + 1 && pathStartsWith(a, b);
/** Returns true when `a` equals or is an ancestor of `b`. */
export const pathIsCommon = (a: Path, b: Path) => pathStartsWith(b, a);
/** Returns true when `a` is a strict descendant of `b`. */
export const pathIsDescendant = (a: Path, b: Path) => pathIsAncestor(b, a);
/** Returns true when `a` is the immediate parent of `b`. */
export const pathIsParent = (a: Path, b: Path) => pathIsChild(b, a);
/** Returns true when `a` and `b` share the same parent and differ at their last index. */
export const pathIsSibling = (a: Path, b: Path) =>
  a.length > 0 &&
  a.length === b.length &&
  a.at(-1) !== b.at(-1) &&
  pathEquals(a.slice(0, -1), b.slice(0, -1));
/** Returns all ancestor paths of `p` including `p` itself. */
export const pathLevels = (p: Path, opts?: { readonly reverse?: boolean }) =>
  pathSlices(p, p.length + 1, opts);
/** Returns the next sibling path after `p`. */
export const pathNext = (p: Path): Path => stepPath(p, 1);
/** Returns the parent path of `p`, throwing on root `[]`. */
export const pathParent = (p: Path): Path => {
  if (!p.length) throw new RangeError('Cannot get parent path of root []');
  return p.slice(0, -1);
};
/** Returns the previous sibling path before `p`. */
export const pathPrevious = (p: Path): Path => stepPath(p, -1);
/** Returns the suffix of `p` relative to ancestor path `anc`. */
export const pathRelative = (p: Path, anc: Path): Path => {
  if (!pathStartsWith(p, anc)) {
    throw new RangeError('Path is not a descendant of ancestor');
  }
  return p.slice(anc.length);
};

/** Compares two document points (`-1`, `0`, or `1`). */
export function pointCompare(a: Point, b: Point): -1 | 0 | 1 {
  return comparePoints(a, b);
}
/** Returns true when `a` and `b` have identical path and offset. */
export const pointEquals = (a: Point, b: Point) =>
  a.offset === b.offset && pathEquals(a.path, b.path);
/** Returns true when `a` occurs strictly after `b`. */
export const pointIsAfter = (a: Point, b: Point) => comparePoints(a, b) === 1;
/** Returns true when `a` occurs strictly before `b`. */
export const pointIsBefore = (a: Point, b: Point) => comparePoints(a, b) === -1;
/** Returns true when `v` is a valid `{ path, offset }` point. */
export const isPoint = (v: unknown): v is Point =>
  isObj(v) && isNonNegInt(v.offset) && pathIsPath(v.path);

const rangeEndpoints = (range: Range | Selection) => {
  const r = range as Partial<Range>;
  return r.anchor && r.focus ? ([r.anchor, r.focus] as const) : null;
};
/** Returns true when `v` is a valid `{ anchor, focus }` range. */
export const isRange = (v: unknown): v is Range =>
  isObj(v) && isPoint(v.anchor) && isPoint(v.focus);
/** Returns true when `r`'s focus occurs strictly before its anchor. */
export const rangeIsBackward = (r: Range | Selection) => {
  const ep = rangeEndpoints(r);
  return Boolean(ep && comparePoints(ep[0], ep[1]) === 1);
};
/** Returns true when `r`'s anchor and focus are equal (or non-range). */
export const rangeIsCollapsed = (r: Range | Selection) => {
  const ep = rangeEndpoints(r);
  return !ep || pointEquals(ep[0], ep[1]);
};
/** Returns true when `r` has distinct anchor and focus points. */
export const rangeIsExpanded = (r: Range | Selection) => !rangeIsCollapsed(r);
/** Returns true when `r` is not backward. */
export const rangeIsForward = (r: Range | Selection) => !rangeIsBackward(r);
/** Returns `[start, end]` points of `range` ordered by document position (or reversed). */
export const rangeEdges = (
  range: Range | Selection,
  options?: { readonly reverse?: boolean }
): readonly [Point, Point] => {
  const r = range as Range;
  return Boolean(options?.reverse) !== rangeIsBackward(r)
    ? [r.focus, r.anchor]
    : [r.anchor, r.focus];
};
/** Returns the start point of `r` in document order. */
export const rangeStart = (r: Range | Selection): Point => rangeEdges(r)[0];
/** Returns the end point of `r` in document order. */
export const rangeEnd = (r: Range | Selection): Point => rangeEdges(r)[1];
/** Returns true when two ranges have equal anchor and focus points. */
export function rangeEquals<TRange extends Range | Selection | null>(
  range: TRange,
  another: TRange
): boolean {
  if (range === another) return true;
  const a = range && rangeEndpoints(range);
  const b = another && rangeEndpoints(another);
  return Boolean(a && b && pointEquals(a[0], b[0]) && pointEquals(a[1], b[1]));
}
/** Returns true when `range` intersects `target` (path, point, or range). */
export function rangeIncludes(
  range: Range | Selection,
  target: Location | Selection
): boolean {
  const [start, end] = rangeEdges(range);
  if (isRange(target)) {
    const [s, e] = rangeEdges(target);
    return comparePoints(start, e) <= 0 && comparePoints(s, end) <= 0;
  }
  if (isPoint(target)) {
    return comparePoints(start, target) <= 0 && comparePoints(target, end) <= 0;
  }
  return (
    Array.isArray(target) &&
    (pathCompare(target, start.path) >= 0 ||
      pathIsAncestor(target, start.path)) &&
    (pathCompare(target, end.path) <= 0 || pathIsAncestor(target, end.path))
  );
}
/** Returns the overlapping range between `range` and `another`, or `null`. */
export function rangeIntersection(
  range: Range | Selection,
  another: Range | Selection
): Range | null {
  const [s1, e1] = rangeEdges(range);
  const [s2, e2] = rangeEdges(another);
  const start = comparePoints(s1, s2) >= 0 ? s1 : s2;
  const end = comparePoints(e1, e2) <= 0 ? e1 : e2;
  return comparePoints(start, end) > 0 ? null : { anchor: start, focus: end };
}
/** Yields `[anchor, 'anchor']` and `[focus, 'focus']` entries for `range`. */
export function* rangePoints(
  range: Range | Selection
): Generator<PointEntry, void, undefined> {
  const ep = rangeEndpoints(range);
  if (!ep) return;
  yield [ep[0], 'anchor'];
  yield [ep[1], 'focus'];
}
/** Returns true when `range` completely contains `target`. */
export function rangeSurrounds(
  range: Range | Selection,
  target: Range | Selection
): boolean {
  const [s1, e1] = rangeEdges(range);
  const [s2, e2] = rangeEdges(target);
  return comparePoints(s1, s2) <= 0 && comparePoints(e2, e1) <= 0;
}

const matchesProps = (
  node: Record<string, unknown>,
  props: Record<string, unknown>,
  skip: string
) => Object.entries(props).every(([k, v]) => k === skip || node[k] === v);

/** Returns true when `value` is an array of `ElementNode` items. */
export const isElementList = (
  value: unknown
): value is readonly ElementNode[] =>
  Array.isArray(value) && value.every(isElementNode);
/** Returns true when `value` is an `ElementNode` whose `type` equals `type`. */
export const isElementType = <TType extends string>(
  value: unknown,
  type: TType
): value is ElementNode & { readonly type: TType } =>
  isElementNode(value) && value.type === type;
/** Returns true when every non-`children` property in `props` strictly matches `element`. */
export const elementMatches = (
  element: ElementNode,
  props: Partial<ElementNode>
) => matchesProps(element, props, 'children');
/** Returns true when two text nodes have identical marks (and text unless `loose`). */
export const textEquals = (
  text: TextNode,
  another: TextNode,
  options?: { readonly loose?: boolean }
) =>
  (Boolean(options?.loose) || text.text === another.text) &&
  hasSameLeafMarks(text, another);
/** Returns true when `value` is an array of `TextNode` items. */
export const isTextList = (value: unknown): value is readonly TextNode[] =>
  Array.isArray(value) && value.every(isTextNode);
/** Returns true when every non-`text` property in `props` strictly matches `text`. */
export const textMatches = (text: TextNode, props: Partial<TextNode>) =>
  matchesProps(text, props, 'text');

export function childrenOf(root: unknown): readonly Descendant[] {
  if (Array.isArray(root)) return root;
  if (!isObj(root)) return [];
  const { read } = root as { readonly read?: { readonly children?: unknown } };
  if (read != null && isFunction(read.children)) {
    return read.children() as readonly Descendant[];
  }
  return isFunction(root.children)
    ? (root.children() as readonly Descendant[])
    : Array.isArray(root.children)
      ? root.children
      : [];
}

/** Returns the descendant at `path` inside `root`, or `undefined` if missing. */
export const nodeAt = (root: NodeRoot, path: Path): Descendant | undefined =>
  path.length
    ? (getNodeAt(childrenOf(root), path) ?? undefined)
    : !Array.isArray(root) && isNode(root)
      ? root
      : undefined;

const nodeAtOrThrow = (root: NodeRoot, path: Path): Descendant => {
  const found = nodeAt(root, path);
  if (!found) {
    throw new RangeError(
      path.length
        ? `Cannot find descendant at path [${path.join(',')}]`
        : 'Cannot get root container as Descendant at empty path []'
    );
  }
  return found;
};

/** Returns the child of `node` at `index`, throwing when out of bounds. */
export function nodeChild(
  node: Descendant | NodeRootLike,
  index: number
): Descendant {
  const found = childrenOf(node)[index];
  if (!found) throw new RangeError(`No child at index ${index}`);
  return found;
}

/** Iterates direct `[child, path]` entries of the node at `path` inside `root`. */
export function* nodeChildren(
  root: NodeRoot,
  path: Path,
  options?: { readonly reverse?: boolean }
): Generator<NodeEntry, void, undefined> {
  const kids = childrenOf(path.length ? nodeAtOrThrow(root, path) : root);
  const step = options?.reverse ? -1 : 1;
  for (
    let i = options?.reverse ? kids.length - 1 : 0;
    i >= 0 && i < kids.length;
    i += step
  ) {
    yield [kids[i], [...path, i]];
  }
}

type WalkOpts = {
  readonly from?: Path;
  readonly pass?: (entry: NodeEntry) => boolean;
  readonly reverse?: boolean;
  readonly to?: Path;
};

/** Iterates `[node, path]` entries in `root` in pre-order (or reverse). */
export function* nodeNodes(
  root: NodeRoot,
  options?: WalkOpts
): Generator<NodeEntry, void, undefined> {
  const walk = function* (
    nodes: readonly Descendant[],
    prefix: Path
  ): Generator<NodeEntry, void, undefined> {
    const step = options?.reverse ? -1 : 1;
    for (
      let i = options?.reverse ? nodes.length - 1 : 0;
      i >= 0 && i < nodes.length;
      i += step
    ) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (
        options?.from &&
        pathCompare(path, options.from) < 0 &&
        !pathIsAncestor(path, options.from)
      ) {
        continue;
      }
      if (options?.to && pathCompare(path, options.to) > 0) {
        if (!options.reverse) return;
        continue;
      }
      yield [node, path];
      if (isElementNode(node) && !options?.pass?.([node, path])) {
        yield* walk(node.children, path);
      }
    }
  };
  if (!Array.isArray(root) && isNode(root)) {
    yield [root, []];
    if (isElementNode(root) && !options?.pass?.([root, []])) {
      yield* walk(root.children, []);
    }
    return;
  }
  yield* walk(childrenOf(root), []);
}

/** Iterates all descendant `[node, path]` entries strictly below `root`. */
export function* nodeDescendants(
  root: NodeRoot
): Generator<NodeEntry, void, undefined> {
  yield* nodeNodes(childrenOf(root));
}

/** Iterates all `ElementNode` entries in `root`. */
export function* nodeElements(
  root: NodeRoot,
  options?: WalkOpts
): Generator<NodeEntry<ElementNode>, void, undefined> {
  for (const entry of nodeNodes(root, options)) {
    if (isElementNode(entry[0])) yield entry as NodeEntry<ElementNode>;
  }
}

/** Iterates all `TextNode` entries in `root`. */
export function* nodeTexts(
  root: NodeRoot,
  options?: Pick<WalkOpts, 'from' | 'to'>
): Generator<NodeEntry<TextNode>, void, undefined> {
  for (const entry of nodeNodes(childrenOf(root), options)) {
    if (isTextNode(entry[0])) yield entry as NodeEntry<TextNode>;
  }
}

function edgeLeaf(
  root: NodeRoot,
  path: Path,
  last: boolean
): NodeEntry<TextNode> {
  let cur: NodeRoot = path.length ? nodeAtOrThrow(root, path) : root;
  const out = [...path];
  while (Array.isArray(cur) || !isTextNode(cur)) {
    const kids = childrenOf(cur);
    if (!kids.length) {
      throw new RangeError(`Node at [${out.join(',')}] has no children`);
    }
    const idx = last ? kids.length - 1 : 0;
    cur = kids[idx];
    out.push(idx);
  }
  return [cur, out];
}

/** Returns the first `[TextNode, Path]` entry inside `path`. */
export const nodeFirst = (
  root: NodeRoot,
  path: Path = []
): NodeEntry<TextNode> => edgeLeaf(root, path, false);
/** Returns the last `[TextNode, Path]` entry inside `path`. */
export const nodeLast = (
  root: NodeRoot,
  path: Path = []
): NodeEntry<TextNode> => edgeLeaf(root, path, true);
/** Returns true when a descendant exists at `path` inside `root`. */
export const nodeHas = (root: NodeRoot, path: Path) =>
  !path.length || getNodeAt(childrenOf(root), path) !== null;
/** Returns the `TextNode` at `path`, throwing if missing or not a text node. */
export function nodeLeaf(root: NodeRoot, path: Path): TextNode {
  const node = nodeAtOrThrow(root, path);
  if (!isTextNode(node)) {
    throw new TypeError(`Node at [${path.join(',')}] is not a TextNode`);
  }
  return node;
}

/** Concatenates all plain text within a node or node container. */
export function nodeText(node: NodeRoot): string {
  if (!Array.isArray(node) && isTextNode(node)) return node.text;
  let out = '';
  for (const kid of childrenOf(node)) out += nodeText(kid);
  return out;
}
