import { cloneRecords, cloneValue, pathCompare, pathEquals } from './clone';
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
  | {
      readonly status: 'ambiguous' | 'orphaned';
    };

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

/** Pure utility functions for comparing, traversing, and transforming document paths. */
export const PathApi = {
  /** Returns all ancestor paths of `path` (root-first, or reversed when `reverse` is true). */
  ancestors(
    path: Path,
    options?: { readonly reverse?: boolean }
  ): readonly Path[] {
    const out: Path[] = [];
    for (let i = 0; i < path.length; i += 1) {
      out.push(path.slice(0, i));
    }
    return options?.reverse ? out.reverse() : out;
  },
  /** Returns the longest common prefix of two paths. */
  common(path: Path, another: Path): Path {
    const out: number[] = [];
    const len = Math.min(path.length, another.length);
    for (let i = 0; i < len; i += 1) {
      if (path[i] !== another[i]) break;
      out.push(path[i]);
    }
    return out;
  },
  /** Compares two paths lexicographically (-1, 0, or 1). */
  compare: pathCompare,
  /** Returns true if `path` ends after `another` at their shared depth. */
  endsAfter(path: Path, another: Path): boolean {
    const i = path.length - 1;
    if (i < 0 || another.length <= i) return false;
    const a = path.slice(0, i);
    const b = another.slice(0, i);
    return pathEquals(a, b) && path[i] > another[i];
  },
  /** Returns true if `path` ends at the same prefix and index as `another`. */
  endsAt(path: Path, another: Path): boolean {
    const i = path.length;
    return another.length >= i && pathEquals(path, another.slice(0, i));
  },
  /** Returns true if `path` ends before `another` at their shared depth. */
  endsBefore(path: Path, another: Path): boolean {
    const i = path.length - 1;
    if (i < 0 || another.length <= i) return false;
    const a = path.slice(0, i);
    const b = another.slice(0, i);
    return pathEquals(a, b) && path[i] < another[i];
  },
  /** Returns true if two paths have identical length and indices. */
  equals: pathEquals,
  /** Returns true if `path` has a previous sibling (`lastIndex > 0`). */
  hasPrevious(path: Path): boolean {
    return path.length > 0 && (path.at(-1) ?? 0) > 0;
  },
  /** Returns true if `path` sorts after `another`. */
  isAfter(path: Path, another: Path): boolean {
    return pathCompare(path, another) === 1;
  },
  /** Returns true if `path` is a strict ancestor of `another`. */
  isAncestor(path: Path, another: Path): boolean {
    if (path.length >= another.length) return false;
    for (let i = 0; i < path.length; i += 1) {
      if (path[i] !== another[i]) return false;
    }
    return true;
  },
  /** Returns true if `path` sorts before `another`. */
  isBefore(path: Path, another: Path): boolean {
    return pathCompare(path, another) === -1;
  },
  /** Returns true if `path` is a direct child of `another`. */
  isChild(path: Path, another: Path): boolean {
    return (
      path.length === another.length + 1 && PathApi.isAncestor(another, path)
    );
  },
  /** Returns true if `path` equals or is an ancestor of `another`. */
  isCommon(path: Path, another: Path): boolean {
    return pathEquals(path, another) || PathApi.isAncestor(path, another);
  },
  /** Returns true if `path` is a strict descendant of `another`. */
  isDescendant(path: Path, another: Path): boolean {
    return PathApi.isAncestor(another, path);
  },
  /** Returns true if `path` is the direct parent of `another`. */
  isParent(path: Path, another: Path): boolean {
    return PathApi.isChild(another, path);
  },
  /** Type guard checking whether `value` is a valid non-negative integer Path. */
  isPath(value: unknown): value is Path {
    if (!Array.isArray(value)) return false;
    for (const seg of value) {
      if (typeof seg !== 'number' || !Number.isInteger(seg) || seg < 0) {
        return false;
      }
    }
    return true;
  },
  /** Returns true if `path` and `another` share the same parent with different last index. */
  isSibling(path: Path, another: Path): boolean {
    if (path.length === 0 || path.length !== another.length) return false;
    const last = path.length - 1;
    if (path[last] === another[last]) return false;
    for (let i = 0; i < last; i += 1) {
      if (path[i] !== another[i]) return false;
    }
    return true;
  },
  /** Returns all prefix paths from `[]` through `path` inclusive. */
  levels(path: Path, options?: { readonly reverse?: boolean }): Path[] {
    const out: Path[] = [];
    for (let i = 0; i <= path.length; i += 1) {
      out.push(path.slice(0, i));
    }
    return options?.reverse ? out.reverse() : out;
  },
  /** Returns the next sibling path. */
  next(path: Path): Path {
    if (path.length === 0) {
      throw new RangeError('Cannot get next path of root []');
    }
    const copy = path.slice();
    copy[copy.length - 1] += 1;
    return copy;
  },
  /** Returns the parent path. */
  parent(path: Path): Path {
    if (path.length === 0) {
      throw new RangeError('Cannot get parent path of root []');
    }
    return path.slice(0, -1);
  },
  /** Returns the previous sibling path. */
  previous(path: Path): Path {
    if (path.length === 0 || path.at(-1) === 0) {
      throw new RangeError('Cannot get previous path of index 0 or root []');
    }
    const copy = path.slice();
    copy[copy.length - 1] -= 1;
    return copy;
  },
  /** Returns `path` relative to `ancestor`. */
  relative(path: Path, ancestor: Path): Path {
    if (!PathApi.isCommon(ancestor, path)) {
      throw new RangeError('Path is not a descendant of ancestor');
    }
    return path.slice(ancestor.length);
  },
} as const;

/** Pure utility functions for comparing and testing equality on document points. */
export const PointApi = {
  /** Compares two points in document order (-1, 0, or 1). */
  compare(point: Point, another: Point): -1 | 0 | 1 {
    const cmp = pathCompare(point.path, another.path);
    if (cmp !== 0) return cmp;
    if (point.offset < another.offset) return -1;
    if (point.offset > another.offset) return 1;
    return 0;
  },
  /** Returns true if two points have identical path and offset. */
  equals(point: Point, another: Point): boolean {
    return (
      point.offset === another.offset && pathEquals(point.path, another.path)
    );
  },
  /** Returns true if `point` is strictly after `another`. */
  isAfter(point: Point, another: Point): boolean {
    return PointApi.compare(point, another) === 1;
  },
  /** Returns true if `point` is strictly before `another`. */
  isBefore(point: Point, another: Point): boolean {
    return PointApi.compare(point, another) === -1;
  },
  /** Type guard checking whether `value` is a valid Point. */
  isPoint(value: unknown): value is Point {
    if (typeof value !== 'object' || value === null) return false;
    const obj = value as Record<string, unknown>;
    return (
      typeof obj.offset === 'number' &&
      Number.isInteger(obj.offset) &&
      obj.offset >= 0 &&
      PathApi.isPath(obj.path)
    );
  },
} as const;

/** Pure utility functions for inspecting and normalizing document ranges. */
export const RangeApi = {
  /** Returns `[start, end]` ordered in document order (or reversed when `reverse` is true). */
  edges(
    range: Range | Selection,
    options?: { readonly reverse?: boolean }
  ): readonly [Point, Point] {
    const r = range as Range;
    const backward = RangeApi.isBackward(r);
    const start = backward ? r.focus : r.anchor;
    const end = backward ? r.anchor : r.focus;
    return options?.reverse ? [end, start] : [start, end];
  },
  /** Returns the later endpoint of `range`. */
  end(range: Range | Selection): Point {
    return RangeApi.edges(range)[1];
  },
  /** Returns true if two nullable ranges have identical anchor and focus. */
  equals<TRange extends Range | Selection | null>(
    range: TRange,
    another: TRange
  ): boolean {
    if (range === another) return true;
    if (!range || !another) return false;
    const a = range as Range;
    const b = another as Range;
    if (!a.anchor || !b.anchor || !a.focus || !b.focus) return false;
    return (
      PointApi.equals(a.anchor, b.anchor) && PointApi.equals(a.focus, b.focus)
    );
  },
  /** Returns true if `range` includes `target` (Path, Point, or Range). */
  includes(range: Range | Selection, target: Location | Selection): boolean {
    const [start, end] = RangeApi.edges(range);
    if (RangeApi.isRange(target)) {
      const [tStart, tEnd] = RangeApi.edges(target);
      return (
        PointApi.compare(start, tEnd) <= 0 && PointApi.compare(tStart, end) <= 0
      );
    }
    if (PointApi.isPoint(target)) {
      return (
        PointApi.compare(start, target) <= 0 &&
        PointApi.compare(target, end) <= 0
      );
    }
    if (!Array.isArray(target)) return false;
    const cmpStart = pathCompare(target, start.path);
    const cmpEnd = pathCompare(target, end.path);
    const isAfterStart =
      cmpStart >= 0 || PathApi.isAncestor(target, start.path);
    const isBeforeEnd = cmpEnd <= 0 || PathApi.isAncestor(target, end.path);
    return isAfterStart && isBeforeEnd;
  },
  /** Returns the overlapping intersection of two ranges, or `null` if disjoint. */
  intersection(
    range: Range | Selection,
    another: Range | Selection
  ): Range | null {
    const [s1, e1] = RangeApi.edges(range);
    const [s2, e2] = RangeApi.edges(another);
    const start = PointApi.compare(s1, s2) >= 0 ? s1 : s2;
    const end = PointApi.compare(e1, e2) <= 0 ? e1 : e2;
    if (PointApi.compare(start, end) > 0) return null;
    return { anchor: start, focus: end };
  },
  /** Returns true if `range.anchor` is strictly after `range.focus`. */
  isBackward(range: Range | Selection): boolean {
    const r = range as Range;
    if (!r.anchor || !r.focus) return false;
    return PointApi.compare(r.anchor, r.focus) === 1;
  },
  /** Returns true if `range.anchor` equals `range.focus`. */
  isCollapsed(range: Range | Selection): boolean {
    const r = range as Range;
    if (!r.anchor || !r.focus) return true;
    return PointApi.equals(r.anchor, r.focus);
  },
  /** Returns true if `range` spans a non-zero distance. */
  isExpanded(range: Range | Selection): boolean {
    return !RangeApi.isCollapsed(range);
  },
  /** Returns true if `range` is not backward. */
  isForward(range: Range | Selection): boolean {
    return !RangeApi.isBackward(range);
  },
  /** Type guard checking whether `value` is a valid Range. */
  isRange(value: unknown): value is Range {
    if (typeof value !== 'object' || value === null) return false;
    const obj = value as Record<string, unknown>;
    return PointApi.isPoint(obj.anchor) && PointApi.isPoint(obj.focus);
  },
  /**
   * Yields `[anchor, 'anchor']` and `[focus, 'focus']`.
   * @yields {PointEntry} Each endpoint paired with its role.
   */
  *points(range: Range | Selection): Generator<PointEntry, void, undefined> {
    const r = range as Range;
    if (!r.anchor || !r.focus) return;
    yield [r.anchor, 'anchor'];
    yield [r.focus, 'focus'];
  },
  /** Returns the earlier endpoint of `range`. */
  start(range: Range | Selection): Point {
    return RangeApi.edges(range)[0];
  },
  /** Returns true if `range` completely surrounds `target`. */
  surrounds(range: Range | Selection, target: Range | Selection): boolean {
    const [s1, e1] = RangeApi.edges(range);
    const [s2, e2] = RangeApi.edges(target);
    return PointApi.compare(s1, s2) <= 0 && PointApi.compare(e2, e1) <= 0;
  },
} as const;

/** Pure ElementNode utility namespace. */
export const ElementApi = {
  /** Type guard checking whether `value` is an ElementNode. */
  isElement: isElementNode,
  /** Type guard checking whether `value` is a list of ElementNodes. */
  isElementList(value: unknown): value is readonly ElementNode[] {
    return Array.isArray(value) && value.every(isElementNode);
  },
  /** Type guard checking whether `value` is an ElementNode matching `type`. */
  isElementType<TType extends string>(
    value: unknown,
    type: TType
  ): value is ElementNode & { readonly type: TType } {
    return isElementNode(value) && value.type === type;
  },
  /** Returns true if `element` has every own key/value present in `props`. */
  matches(element: ElementNode, props: Partial<ElementNode>): boolean {
    for (const [k, v] of Object.entries(props)) {
      if (k === 'children') continue;
      if (element[k] !== v) return false;
    }
    return true;
  },
} as const;

/** Pure TextNode utility namespace. */
export const TextApi = {
  /** Returns true if two TextNodes have identical text and mark properties. */
  equals(
    text: TextNode,
    another: TextNode,
    options?: { readonly loose?: boolean }
  ): boolean {
    if (!options?.loose && text.text !== another.text) return false;
    const keysA = Object.keys(text).filter(
      (k) => k !== 'text' && text[k] !== undefined
    );
    const keysB = Object.keys(another).filter(
      (k) => k !== 'text' && another[k] !== undefined
    );
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (text[k] !== another[k]) return false;
    }
    return true;
  },
  /** Type guard checking whether `value` is a TextNode. */
  isText: isTextNode,
  /** Type guard checking whether `value` is a list of TextNodes. */
  isTextList(value: unknown): value is readonly TextNode[] {
    return Array.isArray(value) && value.every(isTextNode);
  },
  /** Returns true if `text` has every mark property present in `props`. */
  matches(text: TextNode, props: Partial<TextNode>): boolean {
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') continue;
      if (text[k] !== v) return false;
    }
    return true;
  },
} as const;

function childrenOf(
  root: Descendant | NodeRootLike | readonly Descendant[]
): readonly Descendant[] {
  if (Array.isArray(root)) return root;
  if ('children' in root && Array.isArray(root.children)) return root.children;
  return [];
}

/** Pure utility functions for traversing and reading document node trees. */
export const NodeApi = {
  /** Returns direct child at `index` of `node`. */
  child(node: Descendant | NodeRootLike, index: number): Descendant {
    const kids = childrenOf(node);
    const found = kids[index];
    if (!found) {
      throw new RangeError(`No child at index ${index}`);
    }
    return found;
  },
  /**
   * Yields `[child, [...path, i]]` entries for `node` at `path`.
   * @yields {NodeEntry} Child node paired with its document path.
   */
  *children(
    root: Descendant | NodeRootLike | readonly Descendant[],
    path: Path,
    options?: { readonly reverse?: boolean }
  ): Generator<NodeEntry, void, undefined> {
    const target = path.length === 0 ? root : NodeApi.get(root, path);
    const kids = childrenOf(target);
    if (options?.reverse) {
      for (let i = kids.length - 1; i >= 0; i -= 1) {
        yield [kids[i], [...path, i]];
      }
    } else {
      for (let i = 0; i < kids.length; i += 1) {
        yield [kids[i], [...path, i]];
      }
    }
  },
  /** Returns the first leaf entry `[TextNode, Path]` under `path`. */
  first(
    root: Descendant | NodeRootLike | readonly Descendant[],
    path: Path = []
  ): NodeEntry<TextNode> {
    let current = path.length === 0 ? root : NodeApi.get(root, path);
    const outPath = [...path];
    while (true) {
      if (!Array.isArray(current) && isTextNode(current)) {
        return [current, outPath];
      }
      const kids = childrenOf(current);
      if (kids.length === 0) {
        throw new RangeError(`Node at [${outPath.join(',')}] has no children`);
      }
      current = kids[0];
      outPath.push(0);
    }
  },
  /** Returns the last leaf entry `[TextNode, Path]` under `path`. */
  last(
    root: Descendant | NodeRootLike | readonly Descendant[],
    path: Path = []
  ): NodeEntry<TextNode> {
    let current = path.length === 0 ? root : NodeApi.get(root, path);
    const outPath = [...path];
    while (true) {
      if (!Array.isArray(current) && isTextNode(current)) {
        return [current, outPath];
      }
      const kids = childrenOf(current);
      if (kids.length === 0) {
        throw new RangeError(`Node at [${outPath.join(',')}] has no children`);
      }
      const idx = kids.length - 1;
      current = kids[idx];
      outPath.push(idx);
    }
  },
  /** Returns the node at `path`, throwing if out of bounds. */
  get(
    root: Descendant | NodeRootLike | readonly Descendant[],
    path: Path
  ): Descendant {
    let kids = childrenOf(root);
    let current: Descendant | undefined;
    for (let i = 0; i < path.length; i += 1) {
      const idx = path[i];
      current = kids[idx];
      if (!current) {
        throw new RangeError(
          `Cannot find descendant at path [${path.join(',')}]`
        );
      }
      if (i < path.length - 1) {
        if (!isElementNode(current)) {
          throw new RangeError(
            `Path [${path.join(',')}] descends into a text node`
          );
        }
        kids = current.children;
      }
    }
    if (!current) {
      if (!Array.isArray(root) && (isElementNode(root) || isTextNode(root))) {
        return root;
      }
      throw new RangeError(
        'Cannot get root container as Descendant at empty path []'
      );
    }
    return current;
  },
  /** Returns the node at `path`, or `undefined` when out of bounds. */
  getIf(
    root: Descendant | NodeRootLike | readonly Descendant[],
    path: Path
  ): Descendant | undefined {
    try {
      return NodeApi.get(root, path);
    } catch {
      return undefined;
    }
  },
  /** Returns true if `path` resolves to a node inside `root`. */
  has(
    root: Descendant | NodeRootLike | readonly Descendant[],
    path: Path
  ): boolean {
    if (path.length === 0) return true;
    let kids = childrenOf(root);
    for (let i = 0; i < path.length; i += 1) {
      const current = kids[path[i]];
      if (!current) return false;
      if (i < path.length - 1) {
        if (!isElementNode(current)) return false;
        kids = current.children;
      }
    }
    return true;
  },
  /**
   * Yields every `[ElementNode, Path]` in pre-order traversal under `root`.
   * @yields {NodeEntry<ElementNode>} Element node paired with its relative path.
   */
  *elements(
    root: Descendant | NodeRootLike | readonly Descendant[],
    options?: {
      readonly from?: Path;
      readonly pass?: (entry: NodeEntry) => boolean;
      readonly reverse?: boolean;
      readonly to?: Path;
    }
  ): Generator<NodeEntry<ElementNode>, void, undefined> {
    for (const [node, path] of NodeApi.nodes(root, options)) {
      if (isElementNode(node)) {
        yield [node, path];
      }
    }
  },
  /** Finds text ranges matching a string, RegExp, or matcher callback inside a node, tree, or editor. */
  findTextRanges(
    root:
      | Descendant
      | NodeRootLike
      | readonly Descendant[]
      | {
          readonly kit?: {
            readonly schema: Pick<
              import('./schema').CompiledSchema,
              'isInline' | 'isVoid'
            >;
          };
          readonly read?: { readonly children: () => readonly Descendant[] };
          readonly children?:
            | readonly Descendant[]
            | (() => readonly Descendant[]);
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
    const basePath = options?.basePath ?? [];
    const ranges: Range[] = [];
    const escapeRegExp = (s: string) =>
      s.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const matchInText = (
      text: string,
      entry: readonly [unknown, Path]
    ): Array<{ readonly end: number; readonly start: number }> => {
      if (typeof query === 'string') {
        if (query.length === 0) return [];
        if (options?.caseSensitive === false) {
          const re = new RegExp(escapeRegExp(query), 'giu');
          const out: Array<{ readonly end: number; readonly start: number }> =
            [];
          for (const m of text.matchAll(re)) {
            if (m[0].length > 0 && m.index !== undefined) {
              out.push({ end: m.index + m[0].length, start: m.index });
            }
          }
          return out;
        }
        const out: Array<{ readonly end: number; readonly start: number }> = [];
        let idx = text.indexOf(query, 0);
        while (idx !== -1) {
          out.push({ end: idx + query.length, start: idx });
          idx = text.indexOf(query, idx + query.length);
        }
        return out;
      }
      if (query instanceof RegExp) {
        const flags = query.flags.includes('g')
          ? query.flags
          : `${query.flags}g`;
        const re = new RegExp(query.source, flags);
        const out: Array<{ readonly end: number; readonly start: number }> = [];
        for (const m of text.matchAll(re)) {
          if (m[0].length > 0 && m.index !== undefined) {
            out.push({ end: m.index + m[0].length, start: m.index });
          }
        }
        return out;
      }
      return Array.from(query(text, entry)).filter(
        (m) =>
          Number.isInteger(m.start) &&
          Number.isInteger(m.end) &&
          m.start >= 0 &&
          m.end > m.start &&
          m.end <= text.length
      );
    };

    const emitForLeaves = (
      leaves: ReadonlyArray<NodeEntry<TextNode>>,
      ownerEntry: readonly [unknown, Path]
    ) => {
      if (leaves.length === 0) return;
      let fullText = '';
      const spans: Array<{
        readonly end: number;
        readonly path: Path;
        readonly start: number;
      }> = [];
      for (const [leaf, p] of leaves) {
        const start = fullText.length;
        fullText += leaf.text;
        spans.push({ end: fullText.length, path: p, start });
      }
      const matches = matchInText(fullText, ownerEntry);
      for (const m of matches) {
        let anchor: Point | null = null;
        let focus: Point | null = null;
        for (const s of spans) {
          if (anchor === null && m.start >= s.start && m.start < s.end) {
            anchor = { offset: m.start - s.start, path: s.path };
          }
          if (m.end > s.start && m.end <= s.end) {
            focus = { offset: m.end - s.start, path: s.path };
            break;
          }
        }
        if (anchor && focus) {
          ranges.push({ anchor, focus });
        }
      }
    };

    const schema =
      options?.schema ??
      (!isTextNode(root) && !isElementNode(root) && 'kit' in root
        ? root.kit?.schema
        : undefined);
    const hidden = (node: Descendant) =>
      options?.content &&
      Array.isArray(node.authored) &&
      node.authored.some((mark) => mark?.kind === 'delete');
    const visit = (node: unknown, path: Path) => {
      if (!node || typeof node !== 'object') return;
      if (isTextNode(node)) {
        if (!hidden(node)) emitForLeaves([[node, path]], [node, path]);
        return;
      }
      if (isElementNode(node) && (hidden(node) || schema?.isVoid(node.type))) {
        return;
      }
      const kids = Array.isArray(node)
        ? (node as readonly Descendant[])
        : 'read' in node &&
            typeof (
              node as { read?: { children?: () => readonly Descendant[] } }
            ).read?.children === 'function'
          ? (
              node as { read: { children: () => readonly Descendant[] } }
            ).read.children()
          : 'children' in node &&
              typeof (node as { children?: unknown }).children === 'function'
            ? (node as { children: () => readonly Descendant[] }).children()
            : 'children' in node &&
                Array.isArray((node as { children?: unknown }).children)
              ? (node as { children: readonly Descendant[] }).children
              : [];

      let leaves: Array<NodeEntry<TextNode>> = [];
      const flush = () => {
        if (leaves.length) emitForLeaves(leaves, [node, path]);
        leaves = [];
      };
      const collect = (children: readonly Descendant[], prefix: Path) => {
        children.forEach((child, index) => {
          const at = [...prefix, index];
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
      collect(kids, path);
      flush();
    };

    visit(root, basePath);
    return ranges;
  },
  /** Type guard checking whether `value` is a Descendant node (ElementNode or TextNode). */
  isDescendant(value: unknown): value is Descendant {
    return isElementNode(value) || isTextNode(value);
  },
  /** Type guard checking whether `value` is an ElementNode. */
  isElement(value: unknown): value is ElementNode {
    return isElementNode(value);
  },
  /** Type guard checking whether `value` is a Descendant node. */
  isNode(value: unknown): value is Descendant {
    return isElementNode(value) || isTextNode(value);
  },
  /** Type guard checking whether `value` is a TextNode. */
  isText(value: unknown): value is TextNode {
    return isTextNode(value);
  },
  /**
   * Yields every `[Descendant, Path]` in `root` (including `root` itself at `[]` when `root` is a node).
   * @yields {NodeEntry} Descendant node paired with its path.
   */
  *nodes(
    root: Descendant | NodeRootLike | readonly Descendant[],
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
      const start = options?.reverse ? nodes.length - 1 : 0;
      const end = options?.reverse ? -1 : nodes.length;
      const step = options?.reverse ? -1 : 1;
      for (let i = start; i !== end; i += step) {
        const node = nodes[i];
        const path = [...prefix, i];
        if (
          options?.from &&
          pathCompare(path, options.from) < 0 &&
          !PathApi.isAncestor(path, options.from)
        ) {
          continue;
        }
        if (options?.to && pathCompare(path, options.to) > 0) {
          if (!options?.reverse) return;
          continue;
        }
        yield [node, path];
        if (isElementNode(node) && !options?.pass?.([node, path])) {
          yield* walk(node.children, path);
        }
      }
    };
    if (!Array.isArray(root) && (isElementNode(root) || isTextNode(root))) {
      yield [root, []];
      if (isElementNode(root) && !options?.pass?.([root, []])) {
        yield* walk(root.children, []);
      }
      return;
    }
    yield* walk(childrenOf(root), []);
  },
  /** Returns the TextNode at `path`, throwing if not a TextNode. */
  leaf(
    root: Descendant | NodeRootLike | readonly Descendant[],
    path: Path
  ): TextNode {
    const node = NodeApi.get(root, path);
    if (!isTextNode(node)) {
      throw new TypeError(`Node at [${path.join(',')}] is not a TextNode`);
    }
    return node;
  },
  /**
   * Yields every `[TextNode, Path]` in document order under `root`.
   * @yields {NodeEntry<TextNode>} Leaf text node paired with its document path.
   */
  *texts(
    root: Descendant | NodeRootLike | readonly Descendant[],
    options?: { readonly from?: Path; readonly to?: Path }
  ): Generator<NodeEntry<TextNode>, void, undefined> {
    const walk = function* (
      nodes: readonly Descendant[],
      prefix: Path
    ): Generator<NodeEntry<TextNode>, void, undefined> {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const path = [...prefix, i];
        if (
          options?.from &&
          pathCompare(path, options.from) < 0 &&
          !PathApi.isAncestor(path, options.from)
        ) {
          continue;
        }
        if (options?.to && pathCompare(path, options.to) > 0) {
          return;
        }
        if (isTextNode(node)) {
          yield [node, path];
        } else {
          yield* walk(node.children, path);
        }
      }
    };
    yield* walk(childrenOf(root), []);
  },
  /**
   * Yields every `[Descendant, Path]` in pre-order traversal under `root`.
   * @yields {NodeEntry} Descendant node paired with its document path.
   */
  *descendants(
    root: Descendant | NodeRootLike | readonly Descendant[]
  ): Generator<NodeEntry, void, undefined> {
    const walk = function* (
      nodes: readonly Descendant[],
      prefix: Path
    ): Generator<NodeEntry, void, undefined> {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const path = [...prefix, i];
        yield [node, path];
        if (isElementNode(node)) {
          yield* walk(node.children, path);
        }
      }
    };
    yield* walk(childrenOf(root), []);
  },
  /** Returns the concatenated plain text string of `node` or descendant array. */
  string(node: Descendant | NodeRootLike | readonly Descendant[]): string {
    if (!Array.isArray(node) && isTextNode(node)) return node.text;
    let out = '';
    const kids = childrenOf(node);
    for (const kid of kids) {
      out += NodeApi.string(kid);
    }
    return out;
  },
} as const;

/** Pure Selection utility namespace covering structured selections. */
export const SelectionApi = {
  /** Constructs a GridSelection from cell paths sharing a parent table. */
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
      !PathApi.equals(anchorCellPath.slice(0, -2), focusCellPath.slice(0, -2))
    ) {
      throw new Error(
        'Grid cell selection endpoints must share one owning grid path.'
      );
    }
    const tablePath = anchorCellPath.slice(0, -2);
    const anchorCell: readonly [number, number] = [
      anchorCellPath.at(-2) ?? 0,
      anchorCellPath.at(-1) ?? 0,
    ];
    const focusCell: readonly [number, number] = [
      focusCellPath.at(-2) ?? 0,
      focusCellPath.at(-1) ?? 0,
    ];
    return {
      anchorCell,
      anchorCellPath,
      focusCell,
      focusCellPath,
      kind: 'grid',
      ...(root !== undefined ? { root } : {}),
      tablePath,
    };
  },
  /** Constructs a NodeSelection from paths, or yields matching `[Descendant, Path]` entries for a tree. */
  nodes: ((
    rootOrPaths:
      | readonly Path[]
      | Descendant
      | NodeRootLike
      | readonly Descendant[],
    selectionOrOptions?: any,
    options?: any
  ): any => {
    if (
      Array.isArray(rootOrPaths) &&
      (rootOrPaths.length === 0 || Array.isArray(rootOrPaths[0]))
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
    const resolvedOpts =
      options ??
      (selectionOrOptions &&
      typeof selectionOrOptions === 'object' &&
      ('match' in selectionOrOptions || 'mode' in selectionOrOptions)
        ? (selectionOrOptions as {
            readonly match?: (node: Descendant, path: Path) => boolean;
          })
        : undefined);
    const out: NodeEntry[] = [];
    for (const entry of NodeApi.descendants(
      rootOrPaths as Descendant | NodeRootLike | readonly Descendant[]
    )) {
      if (!resolvedOpts?.match || resolvedOpts.match(entry[0], entry[1])) {
        out.push(entry);
      }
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
      root: Descendant | NodeRootLike | readonly Descendant[],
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
  /** Returns true if `value` is a TextSelection. */
  isText(value: unknown): value is Extract<Selection, { kind: 'text' }> {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { kind?: unknown }).kind === 'text'
    );
  },
  /** Returns true if `value` is a MultiRangeSelection. */
  isMultiRange(
    value: unknown
  ): value is Extract<Selection, { kind: 'multi-range' }> {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { kind?: unknown }).kind === 'multi-range'
    );
  },
  /** Returns true if `value` is a GridSelection. */
  isGrid(value: unknown): value is Extract<Selection, { kind: 'grid' }> {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { kind?: unknown }).kind === 'grid'
    );
  },
  /** Returns true if `value` is a RecordSelection. */
  isRecord(value: unknown): value is Extract<Selection, { kind: 'record' }> {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { kind?: unknown }).kind === 'record'
    );
  },
  /** Returns true if `value` is a NodeSelection. */
  isNode(value: unknown): value is NodeSelection {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { kind?: unknown }).kind === 'node'
    );
  },
  /** Returns true if `value` is any valid Selection (text, multi-range, grid, node, record, or anchor/focus range). */
  isSelection(value: unknown): value is Selection {
    if (typeof value !== 'object' || value === null) return false;
    const rec = value as Record<string, unknown>;
    if (rec.kind === 'node') {
      return Array.isArray(rec.paths);
    }
    if (rec.kind === 'grid') {
      return Array.isArray(rec.tablePath);
    }
    if (rec.kind === 'record') {
      return typeof rec.collection === 'string' && Array.isArray(rec.ids);
    }
    if (rec.kind === 'multi-range') {
      return (
        Array.isArray(rec.ranges) &&
        rec.ranges.every((r) => RangeApi.isRange(r))
      );
    }
    if (rec.kind === 'text' || rec.kind === undefined) {
      return RangeApi.isRange(rec);
    }
    return false;
  },
  /** Returns true if `selection` is collapsed (for text/multi-range selections). */
  isCollapsed(selection: Selection | null): boolean {
    if (!selection) return false;
    if (selection.kind === 'text') {
      return RangeApi.isCollapsed(selection);
    }
    if (selection.kind === 'multi-range') {
      return selection.ranges.every((r) => RangeApi.isCollapsed(r));
    }
    return false;
  },
  /** Returns the root key named by a Selection or Range (refusing cross-root mismatches). */
  root: resolveSelectionRoot,
} as const;

const FROZEN_CONTENT_SLICES = new WeakSet<object>();

function deepFreezeValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreezeValue(item);
  } else {
    for (const key of Object.keys(value)) {
      deepFreezeValue((value as Record<string, unknown>)[key]);
    }
  }
  return Object.freeze(value);
}

/** ContentSlice construction and validation helpers. */
export const ContentSlice = {
  /** Creates a closed (openStart=0, openEnd=0) frozen ContentSlice from content nodes. */
  closed(
    content: readonly Descendant[],
    options?: {
      readonly records?: EditorDocumentRecords;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ): ContentSlice {
    const slice = Object.freeze({
      content: deepFreezeValue(cloneValue(content)),
      openEnd: 0,
      openStart: 0,
      ...(options?.records !== undefined
        ? { records: deepFreezeValue(cloneRecords(options.records)) }
        : {}),
      ...(options?.roots !== undefined
        ? { roots: deepFreezeValue(cloneValue(options.roots)) }
        : {}),
    });
    FROZEN_CONTENT_SLICES.add(slice);
    return slice;
  },
  /** Creates a validated frozen ContentSlice from JSON-like input. */
  fromJSON(input: {
    readonly content: readonly Descendant[];
    readonly openEnd?: number;
    readonly openStart?: number;
    readonly records?: EditorDocumentRecords;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  }): ContentSlice {
    if (FROZEN_CONTENT_SLICES.has(input)) {
      return input as ContentSlice;
    }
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
  /** Returns true if `value` has the shape of a ContentSlice. */
  isContentSlice(value: unknown): value is ContentSlice {
    if (typeof value !== 'object' || value === null) return false;
    const rec = value as Record<string, unknown>;
    return (
      Array.isArray(rec.content) &&
      typeof rec.openStart === 'number' &&
      typeof rec.openEnd === 'number'
    );
  },
} as const;

function flattenLeavesForQuote(nodes: readonly Descendant[]): {
  readonly fullText: string;
  readonly spans: ReadonlyArray<{
    readonly end: number;
    readonly path: Path;
    readonly start: number;
  }>;
} {
  let fullText = '';
  const spans: Array<{ end: number; path: Path; start: number }> = [];
  for (const [leaf, path] of NodeApi.texts(nodes)) {
    const start = fullText.length;
    fullText += leaf.text;
    spans.push({ end: fullText.length, path, start });
  }
  return { fullText, spans };
}

function pointToFlatOffset(
  spans: ReadonlyArray<{
    readonly end: number;
    readonly path: Path;
    readonly start: number;
  }>,
  pt: Point
): number | null {
  for (const s of spans) {
    if (pathEquals(s.path, pt.path)) {
      return Math.min(s.end, s.start + Math.max(0, pt.offset));
    }
  }
  return null;
}

function flatOffsetToPoint(
  spans: ReadonlyArray<{
    readonly end: number;
    readonly path: Path;
    readonly start: number;
  }>,
  offset: number
): Point | null {
  for (const s of spans) {
    if (offset >= s.start && offset <= s.end) {
      return { offset: offset - s.start, path: s.path };
    }
  }
  return null;
}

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
  const rootName = SelectionApi.root(range);
  const roots = options?.roots;
  const targetNodes =
    rootName && rootName !== 'main' && roots && Object.hasOwn(roots, rootName)
      ? roots[rootName]
      : nodes;
  const { fullText, spans } = flattenLeavesForQuote(targetNodes);
  const [startPt, endPt] = RangeApi.edges(range);
  const startOff = pointToFlatOffset(spans, startPt);
  const endOff = pointToFlatOffset(spans, endPt);
  if (startOff === null || endOff === null || endOff < startOff) return null;
  return Object.freeze({
    exact: fullText.slice(startOff, endOff),
    hintOffset: startOff,
    prefix: fullText.slice(Math.max(0, startOff - ctxLen), startOff),
    quote: {
      exact: fullText.slice(startOff, endOff),
      prefix: fullText.slice(Math.max(0, startOff - ctxLen), startOff),
      suffix: fullText.slice(
        endOff,
        Math.min(fullText.length, endOff + ctxLen)
      ),
    },
    suffix: fullText.slice(endOff, Math.min(fullText.length, endOff + ctxLen)),
  });
}

/** Relocates a TextQuoteAnchor back to a Range inside `nodes`. */
export function relocateTextQuoteAnchorInNodes(
  nodes: readonly Descendant[],
  anchor: TextQuoteAnchor,
  _options?: Readonly<Record<string, unknown>>
): TextQuoteRelocation {
  const { fullText, spans } = flattenLeavesForQuote(nodes);
  const exact =
    anchor.exact ??
    (typeof anchor.quote === 'string' ? anchor.quote : anchor.quote?.exact) ??
    '';
  const prefix =
    anchor.prefix ??
    (typeof anchor.quote === 'object' && anchor.quote
      ? anchor.quote.prefix
      : undefined) ??
    '';
  const suffix =
    anchor.suffix ??
    (typeof anchor.quote === 'object' && anchor.quote
      ? anchor.quote.suffix
      : undefined) ??
    '';
  if (exact.length === 0) {
    return { status: 'orphaned' };
  }
  const matches: number[] = [];
  let idx = fullText.indexOf(exact, 0);
  while (idx !== -1) {
    matches.push(idx);
    idx = fullText.indexOf(exact, idx + 1);
  }
  if (matches.length === 0 && exact.length >= 4 && (prefix || suffix)) {
    let candidate: number | undefined;
    for (
      let pos = prefix.length;
      pos + exact.length + suffix.length <= fullText.length;
      pos++
    ) {
      if (
        !fullText.startsWith(prefix, pos - prefix.length) ||
        !fullText.startsWith(suffix, pos + exact.length)
      ) {
        continue;
      }
      let distance = 0;
      for (let i = 0; i < exact.length && distance < 2; i++) {
        if (exact[i] !== fullText[pos + i]) distance += 1;
      }
      if (distance !== 1) continue;
      if (candidate !== undefined) return { status: 'ambiguous' };
      candidate = pos;
    }
    if (candidate !== undefined) {
      const start = flatOffsetToPoint(spans, candidate);
      const end = flatOffsetToPoint(spans, candidate + exact.length);
      if (start && end) {
        return {
          confidence: 1 - 1 / exact.length,
          distance: 1,
          match: 'fuzzy',
          range: { anchor: start, focus: end },
          status: 'fuzzy',
        };
      }
    }
  }
  if (matches.length === 0) {
    return { status: 'orphaned' };
  }
  let bestIdx = matches[0];
  let bestScore = -1;
  let tiedBest = 0;
  for (const pos of matches) {
    let score = 0;
    if (
      prefix.length > 0 &&
      fullText.slice(Math.max(0, pos - prefix.length), pos) === prefix
    ) {
      score += 2;
    }
    const endPos = pos + exact.length;
    if (
      suffix.length > 0 &&
      fullText.slice(endPos, endPos + suffix.length) === suffix
    ) {
      score += 2;
    }
    if (typeof anchor.hintOffset === 'number') {
      score += 1 / (1 + Math.abs(pos - anchor.hintOffset));
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = pos;
      tiedBest = 1;
    } else if (score === bestScore) {
      tiedBest += 1;
    }
  }
  if (matches.length > 1 && (bestScore === 0 || tiedBest > 1)) {
    return { status: 'ambiguous' };
  }
  const startPt = flatOffsetToPoint(spans, bestIdx);
  const endPt = flatOffsetToPoint(spans, bestIdx + exact.length);
  if (!startPt || !endPt) return { status: 'orphaned' };
  return {
    confidence: matches.length === 1 ? 1 : Math.min(1, bestScore / 5),
    match: 'exact',
    range: { anchor: startPt, focus: endPt },
    status: 'found',
  };
}
