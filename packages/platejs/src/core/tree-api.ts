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
import { isFunction, isNumber, isObj, isString } from './plugin-utils';
import { resolveSelectionRoot } from './selection-root';
import type {
  Descendant,
  ElementNode,
  Path,
  Point,
  Selection,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';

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

interface NodeRootLike {
  readonly children: readonly Descendant[];
}
type NodeRoot = Descendant | NodeRootLike | readonly Descendant[];
type LeafSpan = {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
};

const isNonNegInt = (v: unknown): v is number =>
  isNumber(v) && Number.isInteger(v) && v >= 0;
const isNode = (v: unknown): v is Descendant =>
  isElementNode(v) || isTextNode(v);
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
const isPath = (v: unknown): v is Path =>
  Array.isArray(v) && v.every(isNonNegInt);
const isChildPath = (a: Path, b: Path) =>
  a.length === b.length + 1 && pathStartsWith(a, b);

/** Pure utility functions for comparing, traversing, and transforming document paths. */
export const PathApi = {
  ancestors: (
    path: Path,
    options?: { readonly reverse?: boolean }
  ): readonly Path[] => pathSlices(path, path.length, options),
  common(path: Path, another: Path): Path {
    let i = 0;
    while (i < path.length && i < another.length && path[i] === another[i]) {
      i += 1;
    }
    return path.slice(0, i);
  },
  compare: pathCompare,
  endsAfter: (path: Path, another: Path): boolean => endsDir(path, another, 1),
  endsAt: (path: Path, another: Path): boolean => pathStartsWith(another, path),
  endsBefore: (path: Path, another: Path): boolean =>
    endsDir(path, another, -1),
  equals: pathEquals,
  hasPrevious: (path: Path): boolean => (path.at(-1) ?? 0) > 0,
  isAfter: (path: Path, another: Path): boolean =>
    pathCompare(path, another) === 1,
  isAncestor: pathIsAncestor,
  isBefore: (path: Path, another: Path): boolean =>
    pathCompare(path, another) === -1,
  isChild: isChildPath,
  isCommon: (path: Path, another: Path): boolean =>
    pathStartsWith(another, path),
  isDescendant: (path: Path, another: Path): boolean =>
    pathIsAncestor(another, path),
  isParent: (path: Path, another: Path): boolean => isChildPath(another, path),
  isPath,
  isSibling: (path: Path, another: Path): boolean =>
    path.length > 0 &&
    path.length === another.length &&
    path.at(-1) !== another.at(-1) &&
    pathEquals(path.slice(0, -1), another.slice(0, -1)),
  levels: (path: Path, options?: { readonly reverse?: boolean }): Path[] =>
    pathSlices(path, path.length + 1, options),
  next: (path: Path): Path => stepPath(path, 1),
  parent(path: Path): Path {
    if (!path.length) throw new RangeError('Cannot get parent path of root []');
    return path.slice(0, -1);
  },
  previous: (path: Path): Path => stepPath(path, -1),
  relative(path: Path, ancestor: Path): Path {
    if (!pathStartsWith(path, ancestor)) {
      throw new RangeError('Path is not a descendant of ancestor');
    }
    return path.slice(ancestor.length);
  },
} as const;

const pointEquals = (a: Point, b: Point): boolean =>
  a.offset === b.offset && pathEquals(a.path, b.path);
const isPoint = (v: unknown): v is Point =>
  isObj(v) && isNonNegInt(v.offset) && isPath(v.path);

/** Pure utility functions for comparing and testing equality on document points. */
export const PointApi = {
  compare: comparePoints,
  equals: pointEquals,
  isAfter: (point: Point, another: Point): boolean =>
    comparePoints(point, another) === 1,
  isBefore: (point: Point, another: Point): boolean =>
    comparePoints(point, another) === -1,
  isPoint,
} as const;

const rangeEndpoints = (range: Range | Selection) => {
  const r = range as Partial<Range>;
  return r.anchor && r.focus ? ([r.anchor, r.focus] as const) : null;
};
const isRange = (v: unknown): v is Range =>
  isObj(v) && isPoint(v.anchor) && isPoint(v.focus);
const isBackwardRange = (range: Range | Selection): boolean => {
  const ep = rangeEndpoints(range);
  return Boolean(ep && comparePoints(ep[0], ep[1]) === 1);
};
const isCollapsedRange = (range: Range | Selection): boolean => {
  const ep = rangeEndpoints(range);
  return !ep || pointEquals(ep[0], ep[1]);
};
const rangeEdges = (
  range: Range | Selection,
  options?: { readonly reverse?: boolean }
): readonly [Point, Point] => {
  const r = range as Range;
  return Boolean(options?.reverse) !== isBackwardRange(r)
    ? [r.focus, r.anchor]
    : [r.anchor, r.focus];
};

/** Pure utility functions for inspecting and normalizing document ranges. */
export const RangeApi = {
  edges: rangeEdges,
  end: (range: Range | Selection): Point => rangeEdges(range)[1],
  equals<TRange extends Range | Selection | null>(
    range: TRange,
    another: TRange
  ): boolean {
    if (range === another) return true;
    const a = range && rangeEndpoints(range);
    const b = another && rangeEndpoints(another);
    return Boolean(
      a && b && pointEquals(a[0], b[0]) && pointEquals(a[1], b[1])
    );
  },
  includes(range: Range | Selection, target: Location | Selection): boolean {
    const [start, end] = rangeEdges(range);
    if (isRange(target)) {
      const [s, e] = rangeEdges(target);
      return comparePoints(start, e) <= 0 && comparePoints(s, end) <= 0;
    }
    if (isPoint(target)) {
      return (
        comparePoints(start, target) <= 0 && comparePoints(target, end) <= 0
      );
    }
    return (
      Array.isArray(target) &&
      (pathCompare(target, start.path) >= 0 ||
        pathIsAncestor(target, start.path)) &&
      (pathCompare(target, end.path) <= 0 || pathIsAncestor(target, end.path))
    );
  },
  intersection(
    range: Range | Selection,
    another: Range | Selection
  ): Range | null {
    const [s1, e1] = rangeEdges(range);
    const [s2, e2] = rangeEdges(another);
    const start = comparePoints(s1, s2) >= 0 ? s1 : s2;
    const end = comparePoints(e1, e2) <= 0 ? e1 : e2;
    return comparePoints(start, end) > 0 ? null : { anchor: start, focus: end };
  },
  isBackward: isBackwardRange,
  isCollapsed: isCollapsedRange,
  isExpanded: (range: Range | Selection): boolean => !isCollapsedRange(range),
  isForward: (range: Range | Selection): boolean => !isBackwardRange(range),
  isRange,
  *points(range: Range | Selection): Generator<PointEntry, void, undefined> {
    const ep = rangeEndpoints(range);
    if (!ep) return;
    yield [ep[0], 'anchor'];
    yield [ep[1], 'focus'];
  },
  start: (range: Range | Selection): Point => rangeEdges(range)[0],
  surrounds(range: Range | Selection, target: Range | Selection): boolean {
    const [s1, e1] = rangeEdges(range);
    const [s2, e2] = rangeEdges(target);
    return comparePoints(s1, s2) <= 0 && comparePoints(e2, e1) <= 0;
  },
} as const;

const matchesProps = (
  node: Record<string, unknown>,
  props: Record<string, unknown>,
  skip: string
) => Object.entries(props).every(([k, v]) => k === skip || node[k] === v);

/** Pure ElementNode utility namespace. */
export const ElementApi = {
  isElement: isElementNode,
  isElementList: (value: unknown): value is readonly ElementNode[] =>
    Array.isArray(value) && value.every(isElementNode),
  isElementType: <TType extends string>(
    value: unknown,
    type: TType
  ): value is ElementNode & { readonly type: TType } =>
    isElementNode(value) && value.type === type,
  matches: (element: ElementNode, props: Partial<ElementNode>): boolean =>
    matchesProps(element, props, 'children'),
} as const;

/** Pure TextNode utility namespace. */
export const TextApi = {
  equals: (
    text: TextNode,
    another: TextNode,
    options?: { readonly loose?: boolean }
  ): boolean =>
    (Boolean(options?.loose) || text.text === another.text) &&
    hasSameLeafMarks(text, another),
  isText: isTextNode,
  isTextList: (value: unknown): value is readonly TextNode[] =>
    Array.isArray(value) && value.every(isTextNode),
  matches: (text: TextNode, props: Partial<TextNode>): boolean =>
    matchesProps(text, props, 'text'),
} as const;

function childrenOf(root: unknown): readonly Descendant[] {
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

const getNodeIf = (root: NodeRoot, path: Path): Descendant | undefined =>
  path.length
    ? (getNodeAt(childrenOf(root), path) ?? undefined)
    : !Array.isArray(root) && isNode(root)
      ? root
      : undefined;

const getNodeOrThrow = (root: NodeRoot, path: Path): Descendant => {
  const found = getNodeIf(root, path);
  if (!found) {
    throw new RangeError(
      path.length
        ? `Cannot find descendant at path [${path.join(',')}]`
        : 'Cannot get root container as Descendant at empty path []'
    );
  }
  return found;
};

function edgeLeaf(
  root: NodeRoot,
  path: Path,
  last: boolean
): NodeEntry<TextNode> {
  let cur: NodeRoot = path.length ? getNodeOrThrow(root, path) : root;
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

function* walkNodes(
  root: NodeRoot,
  options?: {
    readonly from?: Path;
    readonly pass?: (entry: NodeEntry) => boolean;
    readonly reverse?: boolean;
    readonly to?: Path;
  }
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

function* walkTexts(
  root: NodeRoot,
  options?: { readonly from?: Path; readonly to?: Path }
): Generator<NodeEntry<TextNode>, void, undefined> {
  for (const entry of walkNodes(childrenOf(root), options)) {
    if (isTextNode(entry[0])) yield entry as NodeEntry<TextNode>;
  }
}

/** Pure utility functions for traversing and reading document node trees. */
export const NodeApi = {
  child(node: Descendant | NodeRootLike, index: number): Descendant {
    const found = childrenOf(node)[index];
    if (!found) throw new RangeError(`No child at index ${index}`);
    return found;
  },
  *children(
    root: NodeRoot,
    path: Path,
    options?: { readonly reverse?: boolean }
  ): Generator<NodeEntry, void, undefined> {
    const kids = childrenOf(path.length ? getNodeOrThrow(root, path) : root);
    const step = options?.reverse ? -1 : 1;
    for (
      let i = options?.reverse ? kids.length - 1 : 0;
      i >= 0 && i < kids.length;
      i += step
    ) {
      yield [kids[i], [...path, i]];
    }
  },
  *descendants(root: NodeRoot): Generator<NodeEntry, void, undefined> {
    yield* walkNodes(childrenOf(root));
  },
  *elements(
    root: NodeRoot,
    options?: {
      readonly from?: Path;
      readonly pass?: (entry: NodeEntry) => boolean;
      readonly reverse?: boolean;
      readonly to?: Path;
    }
  ): Generator<NodeEntry<ElementNode>, void, undefined> {
    for (const entry of walkNodes(root, options)) {
      if (isElementNode(entry[0])) yield entry as NodeEntry<ElementNode>;
    }
  },
  findTextRanges(
    root:
      | NodeRoot
      | {
          readonly children?:
            | readonly Descendant[]
            | (() => readonly Descendant[]);
          readonly kit?: {
            readonly schema: Pick<
              import('./schema').CompiledSchema,
              'isInline' | 'isVoid'
            >;
          };
          readonly read?: { readonly children: () => readonly Descendant[] };
        },
    query:
      | string
      | RegExp
      | ((
          text: string,
          entry: readonly [unknown, Path]
        ) => Iterable<{ readonly end: number; readonly start: number }>),
    options?: {
      readonly basePath?: Path;
      readonly caseSensitive?: boolean;
      readonly content?: boolean;
      readonly schema?: Pick<
        import('./schema').CompiledSchema,
        'isInline' | 'isVoid'
      >;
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
      (!isNode(root) && isObj(root) && 'kit' in root
        ? (
            root as {
              kit?: {
                schema?: Pick<
                  import('./schema').CompiledSchema,
                  'isInline' | 'isVoid'
                >;
              };
            }
          ).kit?.schema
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
    visit(root, options?.basePath ?? []);
    return ranges;
  },
  first: (root: NodeRoot, path: Path = []): NodeEntry<TextNode> =>
    edgeLeaf(root, path, false),
  get: getNodeOrThrow,
  getIf: getNodeIf,
  has: (root: NodeRoot, path: Path): boolean =>
    !path.length || getNodeAt(childrenOf(root), path) !== null,
  isDescendant: isNode,
  isElement: isElementNode,
  isNode,
  isText: isTextNode,
  last: (root: NodeRoot, path: Path = []): NodeEntry<TextNode> =>
    edgeLeaf(root, path, true),
  leaf(root: NodeRoot, path: Path): TextNode {
    const node = getNodeOrThrow(root, path);
    if (!isTextNode(node)) {
      throw new TypeError(`Node at [${path.join(',')}] is not a TextNode`);
    }
    return node;
  },
  nodes: walkNodes,
  string(node: NodeRoot): string {
    if (!Array.isArray(node) && isTextNode(node)) return node.text;
    let out = '';
    for (const kid of childrenOf(node)) out += NodeApi.string(kid);
    return out;
  },
  texts: walkTexts,
} as const;

const isSelKind =
  <K extends Selection['kind']>(kind: K) =>
  (value: unknown): value is Extract<Selection, { kind: K }> =>
    isObj(value) && value.kind === kind;

/** Pure Selection utility namespace covering structured selections. */
export const SelectionApi = {
  grid(input: {
    readonly anchorCellPath: Path;
    readonly focusCellPath: Path;
    readonly root?: RootKey;
  }): import('./types').GridSelection {
    const { anchorCellPath, focusCellPath, root } = input;
    if (
      !Array.isArray(anchorCellPath) ||
      !Array.isArray(focusCellPath) ||
      anchorCellPath.length < 3 ||
      focusCellPath.length !== anchorCellPath.length ||
      !pathEquals(anchorCellPath.slice(0, -2), focusCellPath.slice(0, -2))
    ) {
      throw new Error(
        'Grid cell selection endpoints must share one owning grid path.'
      );
    }
    return {
      anchorCell: [anchorCellPath.at(-2) ?? 0, anchorCellPath.at(-1) ?? 0],
      anchorCellPath,
      focusCell: [focusCellPath.at(-2) ?? 0, focusCellPath.at(-1) ?? 0],
      focusCellPath,
      kind: 'grid',
      ...(root !== undefined ? { root } : {}),
      tablePath: anchorCellPath.slice(0, -2),
    };
  },
  isCollapsed: (selection: Selection | null): boolean =>
    selection?.kind === 'text'
      ? isCollapsedRange(selection)
      : selection?.kind === 'multi-range' &&
        selection.ranges.every(isCollapsedRange),
  isGrid:
    /*#__PURE__*/
    isSelKind('grid'),
  isMultiRange:
    /*#__PURE__*/
    isSelKind('multi-range'),
  isNode:
    /*#__PURE__*/
    isSelKind('node') as (value: unknown) => value is NodeSelection,
  isRecord:
    /*#__PURE__*/
    isSelKind('record'),
  isSelection(value: unknown): value is Selection {
    if (!isObj(value)) return false;
    switch (value.kind) {
      case 'node': {
        return Array.isArray(value.paths);
      }
      case 'grid': {
        return Array.isArray(value.tablePath);
      }
      case 'record': {
        return isString(value.collection) && Array.isArray(value.ids);
      }
      case 'multi-range': {
        return Array.isArray(value.ranges) && value.ranges.every(isRange);
      }
      case 'text':
      case undefined: {
        return isRange(value);
      }
      default: {
        return false;
      }
    }
  },
  isText:
    /*#__PURE__*/
    isSelKind('text'),
  nodes: ((
    rootOrPaths: readonly Path[] | NodeRoot,
    selectionOrOptions?: any,
    options?: any
  ): any => {
    if (
      Array.isArray(rootOrPaths) &&
      (!rootOrPaths.length || Array.isArray(rootOrPaths[0]))
    ) {
      const { anchorPath, focusPath, mode, root } = selectionOrOptions ?? {};
      return {
        kind: 'node' as const,
        ...(anchorPath !== undefined ? { anchorPath } : {}),
        ...(focusPath !== undefined ? { focusPath } : {}),
        ...(mode !== undefined ? { mode } : {}),
        paths: rootOrPaths as readonly Path[],
        ...(root !== undefined ? { root } : {}),
      } satisfies NodeSelection;
    }
    const match = (
      options ??
      (isObj(selectionOrOptions) &&
      ('match' in selectionOrOptions || 'mode' in selectionOrOptions)
        ? selectionOrOptions
        : undefined)
    )?.match as ((node: Descendant, path: Path) => boolean) | undefined;
    const out: NodeEntry[] = [];
    for (const entry of walkNodes(childrenOf(rootOrPaths))) {
      if (!match || match(entry[0], entry[1])) out.push(entry);
    }
    return out;
  }) as {
    (
      paths: readonly Path[],
      options?: {
        readonly anchorPath?: Path;
        readonly focusPath?: Path;
        readonly mode?: 'block' | 'inline' | (string & {});
        readonly root?: RootKey;
      }
    ): NodeSelection;
    (
      root: NodeRoot,
      selectionOrOptions?:
        | Selection
        | Range
        | {
            readonly at?: any;
            readonly match?: (node: Descendant, path: Path) => boolean;
            readonly mode?: string;
            readonly [key: string]: unknown;
          }
        | null,
      options?: {
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly mode?: string;
        readonly [key: string]: unknown;
      }
    ): NodeEntry[];
  },
  root: resolveSelectionRoot,
} as const;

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

/** ContentSlice construction and validation helpers. */
export const ContentSlice = {
  closed: (
    content: readonly Descendant[],
    options?: {
      readonly records?: EditorDocumentRecords;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ): ContentSlice =>
    ContentSlice.fromJSON({ content, openEnd: 0, openStart: 0, ...options }),
  fromJSON(input: {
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
      throw new Error(
        'Content slice open depths must be non-negative integers.'
      );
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
  },
  isContentSlice: (value: unknown): value is ContentSlice =>
    isObj(value) &&
    Array.isArray(value.content) &&
    isNumber(value.openStart) &&
    isNumber(value.openEnd),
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
  const { fullText, spans } = flattenLeaves(walkTexts(targetNodes));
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
  const { fullText, spans } = flattenLeaves(walkTexts(nodes));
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
