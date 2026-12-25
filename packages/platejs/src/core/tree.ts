import {
  cloneRecords,
  cloneValue,
  comparePoints,
  getNodeAt,
  hasSameLeafMarks,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
} from './clone';
import {
  failErr,
  failType,
  isFunction,
  isNumber,
  isObj,
  isString,
} from './plugin-utils';
import { resolveSelectionRoot } from './selection-root';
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
  Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
>;

/** Interchange content slice with open start/end depths and optional named roots/records. */
export interface ContentSlice {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: EditorDocumentRecords;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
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
  readonly suffix?: string;
  readonly [key: string]: unknown;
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
export interface RootPoint extends Point {
  readonly root?: RootKey;
}

/** Anchor/focus text range without selection discriminant. */
export interface Range {
  readonly anchor: RootPoint;
  readonly focus: RootPoint;
}

/** Tuple pairing a document node with its path. */
export type NodeEntry<T extends Descendant = Descendant> = readonly [T, Path];

/** Tuple pairing a selection endpoint with its anchor or focus role. */
export type PointEntry = readonly [Point, 'anchor' | 'focus'];

/** Union of path, point, and range document location types. */
export type Location = Path | Point | Range;

/** Node-level selection targeting one or more element paths. */
export interface NodeSelection {
  readonly anchorPath?: Path;
  readonly focusPath?: Path;
  readonly grid?: any;
  readonly kind: 'node';
  readonly mode?: 'block' | 'inline' | (string & {});
  readonly paths: readonly Path[];
  readonly root?: RootKey;
}

export { isElementNode, isTextNode, pathCompare, pathEquals, pathIsAncestor };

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

/** Returns true when `value` is a list of valid `Descendant` nodes. */
export const isNodeList = (
  value: unknown,
  options?: { readonly deep?: boolean }
): value is readonly Descendant[] =>
  Array.isArray(value) &&
  value.every((item) =>
    options?.deep
      ? isTextNode(item) ||
        (isElementNode(item) && isNodeList(item.children, options))
      : isNode(item)
  );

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
    failType(`Node at [${path.join(',')}] is not a TextNode`);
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

/** Returns a shallow copy of `node` without its content field (`children` or `text`). */
export function nodeExtractProps(
  node: Descendant
): Readonly<Record<string, unknown>> {
  if (isElementNode(node)) {
    const { children: _children, ...props } = node;
    return props;
  }
  const { text: _text, ...props } = node;
  return props;
}

/** Returns true when `node` satisfies a predicate or partial property record. */
export function nodeMatches(
  node: Descendant,
  match:
    | ((node: Descendant, path: Path) => boolean)
    | Partial<ElementNode>
    | Partial<TextNode>,
  path: Path = []
): boolean {
  if (isFunction(match)) return match(node, path);
  if (isElementNode(node)) {
    return elementMatches(node, match);
  }
  return textMatches(node, match);
}

/** Returns the `Descendant` at `path`, throwing if missing. */
export const nodeDescendant = (root: NodeRoot, path: Path): Descendant =>
  nodeAtOrThrow(root, path);

/** Returns the `ElementNode` at `path`, throwing if missing or a text leaf. */
export function nodeAncestor(root: NodeRoot, path: Path): ElementNode {
  const node = nodeAtOrThrow(root, path);
  if (!isElementNode(node)) {
    failType(`Node at [${path.join(',')}] is not an ElementNode`);
  }
  return node;
}

/** Returns the parent `ElementNode` of `path` inside `root`. */
export function nodeParent(root: NodeRoot, path: Path): ElementNode {
  return nodeAncestor(root, pathParent(path));
}

/** Returns the common ancestor `[Descendant, Path]` of `path` and `another`. */
export function nodeCommon(
  root: NodeRoot,
  path: Path,
  another: Path
): NodeEntry {
  const commonPath = pathCommon(path, another);
  return [nodeAtOrThrow(root, commonPath), commonPath];
}

/** Iterates ancestor `[ElementNode, Path]` entries strictly above `path`. */
export function* nodeAncestors(
  root: NodeRoot,
  path: Path,
  options?: { readonly reverse?: boolean }
): Generator<NodeEntry<ElementNode>, void, undefined> {
  for (const ancPath of pathAncestors(path, options)) {
    const node = nodeAt(root, ancPath);
    if (isElementNode(node)) yield [node, ancPath];
  }
}

/** Iterates `[Descendant, Path]` entries from root down to `path` (or reversed). */
export function* nodeLevels(
  root: NodeRoot,
  path: Path,
  options?: { readonly reverse?: boolean }
): Generator<NodeEntry, void, undefined> {
  for (const levelPath of pathLevels(path, options)) {
    const node = nodeAt(root, levelPath);
    if (node) yield [node, levelPath];
  }
}

/** Extracts the cloned sub-tree fragment covered by `range` inside `root`. */
export function nodeFragment(root: NodeRoot, range: Range): Descendant[] {
  const [start, end] = rangeEdges(range);
  const sliceNodes = (
    nodes: readonly Descendant[],
    prefix: Path
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      const cmpStart = pathCompare(path, start.path);
      const cmpEnd = pathCompare(path, end.path);
      const startInside = pathIsAncestor(path, start.path);
      const endInside = pathIsAncestor(path, end.path);
      if (cmpStart < 0 && !startInside) continue;
      if (cmpEnd > 0 && !endInside) break;
      if (isTextNode(node)) {
        const from = cmpStart === 0 ? start.offset : 0;
        const to = cmpEnd === 0 ? end.offset : node.text.length;
        out.push({ ...node, text: node.text.slice(from, to) });
      } else if (startInside || endInside) {
        out.push({ ...node, children: sliceNodes(node.children, path) });
      } else {
        out.push(node);
      }
    }
    return out;
  };
  return sliceNodes(childrenOf(root), []);
}

type LeafSpan = {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
};

/** Flattens text leaves into concatenated text plus per-leaf character spans. */
function flattenLeaves(leaves: Iterable<NodeEntry<TextNode>>) {
  let fullText = '';
  const spans: LeafSpan[] = [];
  for (const [leaf, path] of leaves) {
    const start = fullText.length;
    fullText += leaf.text;
    spans.push({ end: fullText.length, path, start });
  }
  return { fullText, spans };
}

type SchemaProbe = Pick<
  import('./schema').CompiledSchema,
  'isInline' | 'isVoid'
>;

/** Finds text match ranges inside a node, editor, or transaction root. */
export function nodeFindTextRanges(
  root:
    | NodeRoot
    | {
        readonly children?:
          | readonly Descendant[]
          | (() => readonly Descendant[]);
        readonly read?: { readonly children: () => readonly Descendant[] };
        readonly state?: { readonly schema?: SchemaProbe };
      },
  query:
    | string
    | RegExp
    | ((
        text: string,
        entry: readonly [unknown, Path]
      ) => Iterable<{ readonly end: number; readonly start: number }>),
  options?: {
    readonly at?: Path;
    readonly basePath?: Path;
    readonly caseSensitive?: boolean;
    readonly content?: boolean;
    readonly schema?: SchemaProbe;
    readonly [key: string]: unknown;
  }
): Range[] {
  const ranges: Range[] = [];
  const regex =
    query instanceof RegExp
      ? new RegExp(
          query.source,
          query.flags.includes('g') ? query.flags : `${query.flags}g`
        )
      : isString(query) && query && options?.caseSensitive === false
        ? new RegExp(query.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'giu')
        : null;
  const matchText = (text: string, entry: readonly [unknown, Path]) => {
    if (regex) {
      return Array.from(text.matchAll(regex)).flatMap((m) =>
        m[0].length && m.index !== undefined
          ? [{ end: m.index + m[0].length, start: m.index }]
          : []
      );
    }
    if (isString(query)) {
      const out: Array<{ readonly end: number; readonly start: number }> = [];
      for (
        let idx = query ? text.indexOf(query) : -1;
        idx !== -1;
        idx = text.indexOf(query, idx + query.length)
      ) {
        out.push({ end: idx + query.length, start: idx });
      }
      return out;
    }
    return typeof query === 'function'
      ? Array.from(query(text, entry)).filter(
          (m) =>
            isNonNegInt(m.start) &&
            Number.isInteger(m.end) &&
            m.end > m.start &&
            m.end <= text.length
        )
      : [];
  };
  const emit = (
    leaves: ReadonlyArray<NodeEntry<TextNode>>,
    owner: readonly [unknown, Path]
  ) => {
    if (!leaves.length) return;
    const { fullText, spans } = flattenLeaves(leaves);
    for (const m of matchText(fullText, owner)) {
      let anchor: Point | null = null;
      let focus: Point | null = null;
      for (const s of spans) {
        if (!anchor && m.start >= s.start && m.start < s.end) {
          anchor = { offset: m.start - s.start, path: s.path };
        }
        if (m.end > s.start && m.end <= s.end) {
          focus = { offset: m.end - s.start, path: s.path };
          break;
        }
      }
      if (anchor && focus) ranges.push({ anchor, focus });
    }
  };
  const schema =
    options?.schema ??
    (!isNode(root) && isObj(root) && 'state' in root
      ? (root as { state?: { schema?: SchemaProbe } }).state?.schema
      : undefined);
  const hidden = (node: Descendant) =>
    Boolean(
      options?.content &&
      Array.isArray(node.authored) &&
      node.authored.some((mark) => mark?.kind === 'delete')
    );
  const visit = (node: unknown, path: Path) => {
    if (!isObj(node)) return;
    if (isTextNode(node)) {
      if (!hidden(node)) emit([[node, path]], [node, path]);
      return;
    }
    if (isElementNode(node) && (hidden(node) || schema?.isVoid(node.type))) {
      return;
    }
    let leaves: Array<NodeEntry<TextNode>> = [];
    const flush = () => {
      if (leaves.length) emit(leaves, [node, path]);
      leaves = [];
    };
    const collect = (kids: readonly Descendant[], prefix: Path) => {
      kids.forEach((child, i) => {
        const at = [...prefix, i];
        if (hidden(child)) return;
        if (isTextNode(child)) leaves.push([child, at]);
        else if (schema?.isInline(child.type) && !schema.isVoid(child.type)) {
          collect(child.children, at);
        } else {
          flush();
          visit(child, at);
        }
      });
    };
    collect(childrenOf(node), path);
    flush();
  };
  if (options?.at !== undefined) {
    const { at } = options;
    const base = options.basePath ?? [];
    const target = at.length ? nodeAtOrThrow(root as NodeRoot, at) : root;
    visit(target, [...base, ...at]);
    return ranges;
  }
  visit(root, options?.basePath ?? []);
  return ranges;
}

const FROZEN_CONTENT_SLICES =
  /*#__PURE__*/
  new WeakSet<object>();

function deepFreezeValue<T>(value: T): T {
  if (!isObj(value) || Object.isFrozen(value)) return value;
  for (const item of Array.isArray(value) ? value : Object.values(value)) {
    deepFreezeValue(item);
  }
  return Object.freeze(value);
}

/** Constructs a validated, frozen `ContentSlice` from a plain JSON-compatible input object. */
export function contentSliceFromJSON(input: {
  readonly content: readonly Descendant[];
  readonly openEnd?: number;
  readonly openStart?: number;
  readonly records?: EditorDocumentRecords;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}): ContentSlice {
  if (FROZEN_CONTENT_SLICES.has(input)) return input as ContentSlice;
  const openStart = input.openStart ?? 0;
  const openEnd = input.openEnd ?? 0;
  if (
    !Number.isSafeInteger(openStart) ||
    openStart < 0 ||
    !Number.isSafeInteger(openEnd) ||
    openEnd < 0
  ) {
    failErr('Content slice open depths must be non-negative integers.');
  }
  const slice = Object.freeze({
    content: deepFreezeValue(cloneValue(input.content)),
    openEnd,
    openStart,
    ...(input.records !== undefined
      ? { records: deepFreezeValue(cloneRecords(input.records)) }
      : {}),
    ...(input.roots !== undefined
      ? { roots: deepFreezeValue(cloneValue(input.roots)) }
      : {}),
  });
  FROZEN_CONTENT_SLICES.add(slice);
  return slice;
}

/** Returns true when `value` has the structural shape of a `ContentSlice`. */
export const isContentSlice = (value: unknown): value is ContentSlice =>
  isObj(value) &&
  Array.isArray(value.content) &&
  isNumber(value.openStart) &&
  isNumber(value.openEnd);

/** ContentSlice construction and validation helpers. */
export const ContentSlice = {
  closed: (
    content: readonly Descendant[],
    options?: {
      readonly records?: EditorDocumentRecords;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ): ContentSlice =>
    contentSliceFromJSON({ content, openEnd: 0, openStart: 0, ...options }),
  fromJSON: contentSliceFromJSON,
  isContentSlice,
} as const;

const flatOffsetToPoint = (
  spans: readonly LeafSpan[],
  offset: number
): Point | null => {
  const s = spans.find((span) => offset >= span.start && offset <= span.end);
  return s ? { offset: offset - s.start, path: s.path } : null;
};

/** Captures a TextQuoteAnchor for `range` inside `nodes`. */
export function captureTextQuoteAnchorInNodes(
  nodes: readonly Descendant[],
  range: Range,
  options?: {
    readonly contextLength?: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    readonly schema?: unknown;
  }
): TextQuoteAnchor | null {
  const ctxLen = Math.max(0, options?.contextLength ?? 32);
  const rootName = resolveSelectionRoot(range);
  const roots = options?.roots;
  const targetNodes =
    rootName && rootName !== 'main' && roots && Object.hasOwn(roots, rootName)
      ? roots[rootName]
      : nodes;
  const { fullText, spans } = flattenLeaves(nodeTexts(targetNodes));
  const [startPt, endPt] = rangeEdges(range);
  const toOffset = (pt: Point) => {
    const s = spans.find((span) => pathEquals(span.path, pt.path));
    return s ? Math.min(s.end, s.start + Math.max(0, pt.offset)) : null;
  };
  const startOff = toOffset(startPt);
  const endOff = toOffset(endPt);
  if (startOff === null || endOff === null || endOff < startOff) return null;
  const exact = fullText.slice(startOff, endOff);
  const prefix = fullText.slice(Math.max(0, startOff - ctxLen), startOff);
  const suffix = fullText.slice(
    endOff,
    Math.min(fullText.length, endOff + ctxLen)
  );
  return Object.freeze({
    exact,
    hintOffset: startOff,
    prefix,
    quote: { exact, prefix, suffix },
    suffix,
  });
}

/** Relocates a TextQuoteAnchor back to a Range inside `nodes`. */
export function relocateTextQuoteAnchorInNodes(
  nodes: readonly Descendant[],
  anchor: TextQuoteAnchor,
  _options?: Readonly<Record<string, unknown>>
): TextQuoteRelocation {
  const { fullText, spans } = flattenLeaves(nodeTexts(nodes));
  const q = isObj(anchor.quote) ? anchor.quote : undefined;
  const exact =
    anchor.exact ?? (isString(anchor.quote) ? anchor.quote : q?.exact) ?? '';
  const prefix = anchor.prefix ?? q?.prefix ?? '';
  const suffix = anchor.suffix ?? q?.suffix ?? '';
  if (!exact) return { status: 'orphaned' };

  const toRange = (pos: number): Range | null => {
    const a = flatOffsetToPoint(spans, pos);
    const f = flatOffsetToPoint(spans, pos + exact.length);
    return a && f ? { anchor: a, focus: f } : null;
  };

  const matches: number[] = [];
  for (
    let idx = fullText.indexOf(exact);
    idx !== -1;
    idx = fullText.indexOf(exact, idx + 1)
  ) {
    matches.push(idx);
  }

  if (!matches.length) {
    if (exact.length < 4 || (!prefix && !suffix)) return { status: 'orphaned' };
    let cand: number | undefined;
    for (
      let pos = prefix.length;
      pos + exact.length + suffix.length <= fullText.length;
      pos += 1
    ) {
      if (
        !fullText.startsWith(prefix, pos - prefix.length) ||
        !fullText.startsWith(suffix, pos + exact.length)
      ) {
        continue;
      }
      let dist = 0;
      for (let i = 0; i < exact.length && dist < 2; i += 1) {
        if (exact[i] !== fullText[pos + i]) dist += 1;
      }
      if (dist !== 1) continue;
      if (cand !== undefined) return { status: 'ambiguous' };
      cand = pos;
    }
    const range = cand !== undefined ? toRange(cand) : null;
    return range
      ? {
          confidence: 1 - 1 / exact.length,
          distance: 1,
          match: 'fuzzy',
          range,
          status: 'fuzzy',
        }
      : { status: 'orphaned' };
  }

  let bestIdx = matches[0];
  let bestScore = -1;
  let tied = 0;
  for (const pos of matches) {
    const score =
      (prefix &&
      fullText.slice(Math.max(0, pos - prefix.length), pos) === prefix
        ? 2
        : 0) +
      (suffix && fullText.startsWith(suffix, pos + exact.length) ? 2 : 0) +
      (isNumber(anchor.hintOffset)
        ? 1 / (1 + Math.abs(pos - anchor.hintOffset))
        : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = pos;
      tied = 1;
    } else if (score === bestScore) tied += 1;
  }
  if (matches.length > 1 && (!bestScore || tied > 1)) {
    return { status: 'ambiguous' };
  }
  const range = toRange(bestIdx);
  return range
    ? {
        confidence: matches.length === 1 ? 1 : Math.min(1, bestScore / 5),
        match: 'exact',
        range,
        status: 'found',
      }
    : { status: 'orphaned' };
}
