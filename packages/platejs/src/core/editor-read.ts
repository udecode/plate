import {
  cloneValue,
  comparePoints,
  getNodeAt,
  isSafeObjectKey,
  pathCompare,
  pathStartsWith,
  sameValue,
} from './clone';
import {
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  findElement,
} from './commit-pipeline';
import { getEditorHistoryCoordinator } from './editor';
import type {
  EditorRead,
  ReadNodesHelper,
  ReadNodesOptions,
  ReadSelectionHelper,
} from './editor-types';
import {
  createKernelRead,
  extractLeafMarks,
  readMiddleware,
  selectionInScope,
} from './kernel-read';
import { createNodeLookup } from './node-index';
import {
  collectBlocks,
  extractFilterNodeTypes,
  findAncestor,
  queryBounds,
  readTextString,
} from './node-query';
import {
  asObject,
  getOrInit,
  isFunction,
  isNumber,
  isObj,
  isString,
} from './plugin-utils';
import { countWork } from './ports';
import { graphemeStep } from './render-values';
import { extractSlice } from './schema';
import {
  gridPaths,
  rectanglePaths,
  selectedCells,
  TABLE_BOUNDARY_TYPES,
  validPaths,
} from './selected-cells';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import { mapPath } from './step-mapping';
import type { ContentSlice } from './tree-api';
import {
  clampLeafOffset,
  commonPathLength,
  findAdjacentNode,
  isPointLike,
  isRangeLike,
  orderRangePoints,
} from './tx-delete';
import { isSetRootInDoc } from './tx-operations';
import {
  dedupeNodeSelectionPaths,
  optRoot,
  parentAndIndex,
  visitAllRootRefs,
} from './tx-utils';
import type {
  Descendant,
  ElementNode,
  HistoryReadSnapshot,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';
import { findFirstRangeLeaf } from './verbs/marks';
import { walkNodeEntries } from './verbs/nodes';
import { resolveRangeShared } from './verbs/ranges';

type PointWithRoot = Point & { readonly root?: string };
type RangeLike = {
  readonly anchor: PointWithRoot;
  readonly focus: PointWithRoot;
  readonly root?: string;
};
type ReadLocation = Path | Point | RangeLike | Descendant | NodeKey | string;
interface PointStepOptions {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'block' | 'character' | 'line' | 'offset' | 'word';
  readonly voids?: boolean;
}
type BlockQueryOpts = {
  readonly at?: any;
  readonly coverage?: string;
  readonly match?: (node: ElementNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
  readonly type?: unknown;
};

const NON_COLUMN_WRAPPABLE =
  /*#__PURE__*/
  (() =>
    new Set(
      'column columnGroup detailsSummary summary tableCell tableHeaderCell tableRow table_cell table_row td th tr'.split(
        ' '
      )
    ))();

const locationRoot = (t: unknown) =>
  isPointLike(t)
    ? t.root
    : isRangeLike(t)
      ? (t.root ?? trySelectionRoot(t))
      : undefined;

const normRoot = (r: unknown): string | undefined =>
  isString(r) && r && r !== 'main' ? r : undefined;

export function historyQueryMethods(rt: EditorSurfaceRuntime) {
  const src = () =>
    getEditorHistoryCoordinator(rt.getEditor()) ?? rt.getHistoryPort();
  const can = (m: 'canRedo' | 'canUndo') => () =>
    !rt.isWriteBlocked() && Boolean(src()?.[m]?.());
  const canRedo = can('canRedo');
  const canUndo = can('canUndo');
  return {
    canRedo,
    canUndo,
    hasRedo: canRedo,
    hasUndo: canUndo,
    pending: (): 'redo' | 'undo' | null => src()?.pending?.() ?? null,
  };
}

export function collectContributions(
  editor: ReturnType<EditorSurfaceRuntime['getEditor']>,
  pointId: string,
  includeInstance = false
) {
  const seen = new Set<(...args: any[]) => unknown>();
  const scan = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const fn =
        includeInstance && isFunction(item)
          ? item
          : isObj(item) &&
              (isObj(item.point) || isFunction(item.point)) &&
              (item.point as { readonly id?: unknown }).id === pointId &&
              isFunction(item.value)
            ? item.value
            : undefined;
      if (fn) seen.add(fn as (...args: any[]) => unknown);
    }
  };
  for (const { handle } of editor.kit.pluginsOrdered) {
    scan(handle.spec.contributions);
    if (includeInstance) scan(editor.plugin(handle).contributions);
  }
  return [...seen];
}

export const isSetContentRoot = (
  rt: EditorSurfaceRuntime,
  rootName: string | undefined
): boolean =>
  isSetRootInDoc(rt.getEditor().kit.schema, rt.getProjectedRead(), rootName);

// Word movement treats CJK scalars separately and adjacent emoji as one unit.
// Keep explicit ranges so boundaries do not depend on the host's Unicode version.
const cjk = String.raw`[\u2E80-\u2FFF\u3007\u3040-\u312F\u31A0-\u31BF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\u{20000}-\u{2A6DF}\u{2A700}-\u{2EE5F}\u{2F800}-\u{2FA1F}\u{30000}-\u{3347F}]`;
const combining = String.raw`[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\u302A-\u302F\u3099-\u309A\uFE00-\uFE0F\uFE20-\uFE2F\u{16FE4}\u{16FF0}-\u{16FF1}\u{E0100}-\u{E01EF}]`;
const emojiBase = String.raw`[\u00A9\u00AE\u203C\u2049\u2122\u2139\u2194-\u21FF\u2300-\u23FF\u2500-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]`;
const emojiMark = String.raw`[\u20E3\uFE00-\uFE0F\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]`;
const separator = String.raw`[\u0000-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u00BF\u00D7\u00F7\u2000-\u20CF\u2100-\u23FF\u2500-\u2BFF\u2E00-\u2E7F\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\uFFF0-\uFFFF]`;
const core = `(?!${cjk}|${emojiBase}|${separator}).`;
const wordUnits =
  /*#__PURE__*/
  (() =>
    new RegExp(
      `(?:[#*0-9]\\uFE0F?\\u20E3|${emojiBase}(?:${emojiMark}|\\u200d${emojiBase})*)+|${cjk}${combining}*|${core}(?:${combining}|['\u2019]?${core})*`,
      'gu'
    ))();

function wordPositions(text: string, reverse: boolean) {
  const pos: number[] = reverse ? [] : [0];
  for (const m of text.matchAll(wordUnits)) {
    pos.push(reverse ? m.index : m.index + m[0].length);
  }
  if (reverse) {
    pos.push(text.length);
    pos.reverse();
  }
  const end = reverse ? 0 : text.length;
  if (pos.at(-1) !== end) pos.push(end);
  return pos;
}

const stepCharOffset = (text: string, offset: number, reverse: boolean) => {
  const delta = graphemeStep(text, offset, !reverse);
  return reverse
    ? Math.max(0, offset - delta)
    : Math.min(text.length, offset + delta);
};

export function getOrderedSelectionEndpointsFromView(view: ReadView): {
  readonly end: Point;
  readonly root?: string;
  readonly start: Point;
} | null {
  const sel = view.selection;
  if (sel?.kind !== 'text') return null;
  const [start, end] = orderRangePoints(sel.anchor, sel.focus);
  return { end, root: sel.root, start };
}

function searchRoots<T>(
  rt: EditorSurfaceRuntime,
  lookup: (root: string) => T | null
): T | null {
  for (const root of Object.keys(rt.getProjectedRead().roots)) {
    const hit = lookup(root);
    if (hit !== null) return hit;
  }
  return null;
}

const noopUndef = () => undefined;

const hasAuthoredDeleteMark = (node: Descendant) => {
  const raw = (node as Record<string, unknown>).authored;
  return Boolean(
    raw &&
    (Array.isArray(raw) ? raw : [raw]).some(
      (item) => isObj(item) && item.kind === 'delete'
    )
  );
};

type IndexCacheEntry = readonly [number, number, ReadView | undefined, unknown];
type IndexArgCache = readonly [
  WeakMap<object, IndexCacheEntry>,
  Map<unknown, IndexCacheEntry>,
];

function readNodeAccess(rt: EditorSurfaceRuntime, read: EditorRead) {
  const lookup = createNodeLookup(rt, read);
  const { findByKeyOrRef } = lookup;
  return {
    get: ((at?: any, opts?: string | Record<string, unknown>) => {
      const root = isString(opts) ? opts : explicitRootOf(opts);
      const direct = Array.isArray(at) ? read.node(at, root) : undefined;
      const found = Array.isArray(at)
        ? direct
          ? ([direct, at] as const)
          : undefined
        : findByKeyOrRef(at, root);
      if (!found || !isObj(opts)) return found;
      const types = extractFilterNodeTypes(opts.type);
      return (types &&
        (!isElementNode(found[0]) || !types.has(found[0].type))) ||
        (isFunction(opts.match) && !(opts.match as any)(found[0], found[1]))
        ? undefined
        : found;
    }) as ReadNodesHelper['get'],
    lookup,
    path: (at: Path | Descendant | NodeKey | string, root?: string) =>
      Array.isArray(at)
        ? (at as Path)
        : (findByKeyOrRef(at, root ?? rt.scopedRoot)?.[1] ?? null),
  };
}

export function createMountedRead(
  rt: EditorSurfaceRuntime,
  selectionRoot = rt.scopedRoot
): EditorRead {
  const read = createKernelRead(rt, selectionRoot);
  const { get, path } = readNodeAccess(rt, read);
  return Object.assign(read, { nodes: { get, path } });
}

export function createEditorRead(
  rt: EditorSurfaceRuntime,
  selectionRoot = rt.scopedRoot
): EditorRead {
  const { scopedRoot } = rt;
  const read = createKernelRead(rt, selectionRoot);
  const withReadMw = readMiddleware(rt);
  const { get, lookup, path: getPath } = readNodeAccess(rt, read);
  const {
    ensurePropMap,
    findByKeyOrRef,
    findByKeyOrRefWithRoot,
    getRootNodeLookupIndex,
  } = lookup;

  let indexCache: WeakMap<object, Map<object, IndexArgCache>> | undefined;
  type EditorSchema = ReturnType<typeof rt.getEditor>['kit']['schema'];
  let cachedRawSchema: EditorSchema | null = null;
  let cachedBoundSchema: EditorSchema | null = null;
  const getSchema = () => {
    const raw = rt.getEditor().kit.schema;
    if (cachedRawSchema === raw && cachedBoundSchema) return cachedBoundSchema;
    cachedRawSchema = raw;
    return (cachedBoundSchema = {
      ...raw,
      canPlace: (nodes: unknown, options?: Record<string, unknown>) => {
        if (
          options &&
          options.parentType === undefined &&
          options.parent === undefined &&
          Array.isArray(options.at) &&
          options.at.length >= 2 &&
          options.at.every(isNumber)
        ) {
          const parent = read.node(
            (options.at as Path).slice(0, -1),
            normRoot(
              isString(options.root)
                ? options.root
                : (scopedRoot ?? read.selection()?.root)
            )
          );
          if (isElementNode(parent)) {
            return raw.canPlace(nodes, {
              ...options,
              parent,
              parentType: parent.type,
            });
          }
        }
        return raw.canPlace(nodes, options);
      },
    });
  };

  const collectNodes = (
    opts?: ReadNodesOptions
  ): Array<readonly [Descendant, Path]> => {
    const rawAt = opts?.at;
    const root =
      opts?.root ?? (!Array.isArray(rawAt) ? explicitRootOf(rawAt) : undefined);
    const entries = [
      ...walkNodeEntries(
        (p) => read.node(p, root),
        read.blockCount(root),
        (i) => read.blockAt(i, root) ?? undefined,
        {
          bounds:
            !Array.isArray(rawAt) && isObj(rawAt) ? queryBounds(rawAt) : null,
          match: opts?.match,
          onVisit: (checkRange) => {
            countWork('walkedSlots');
            if (checkRange) countWork('tokenRangeVisits');
          },
          scopePath:
            Array.isArray(rawAt) && rawAt.length ? (rawAt as Path) : null,
          types: extractFilterNodeTypes(opts?.type),
        }
      ),
    ];
    if (opts?.reverse) entries.reverse();
    return entries;
  };

  const nodesIter = function* (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    yield* collectNodes(opts);
  };

  const getSel = read.selection;
  const withTextSel = (opts?: ReadNodesOptions, checkRoot = false) => {
    const sel = opts?.at === undefined ? getSel() : null;
    return sel?.kind === 'text' &&
      (!checkRoot ||
        opts?.root === undefined ||
        normRoot(opts.root) === normRoot(sel.root))
      ? { ...opts, at: sel }
      : opts;
  };

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    above: (opts?: ReadNodesOptions) => {
      const rawAt = opts?.at !== undefined ? opts.at : getSel();
      const isKey = isNumber(rawAt) || isString(rawAt);
      const hit = isKey ? findByKeyOrRefWithRoot(rawAt, opts?.root) : undefined;
      const paths: readonly Path[] = Array.isArray(rawAt)
        ? [rawAt]
        : hit
          ? [hit.entry[1]]
          : isRangeLike(rawAt) &&
              Array.isArray(rawAt.anchor.path) &&
              Array.isArray(rawAt.focus.path)
            ? [rawAt.anchor.path, rawAt.focus.path]
            : isObj(rawAt) &&
                rawAt.kind === 'node' &&
                Array.isArray(rawAt.paths)
              ? (rawAt.paths as readonly Path[])
              : isObj(rawAt) && Array.isArray(rawAt.path)
                ? [rawAt.path as Path]
                : [];
      const first = paths[0];
      if (!first) return undefined;
      let startLen = first.length;
      let allEqual = true;
      for (let i = 1; i < paths.length; i += 1) {
        const shared = commonPathLength(first, paths[i]);
        if (shared !== first.length || shared !== paths[i].length) {
          allEqual = false;
        }
        startLen = Math.min(startLen, shared);
      }
      return findAncestor(
        read.node,
        first,
        isKey ? hit?.root : (opts?.root ?? explicitRootOf(rawAt)),
        extractFilterNodeTypes(opts?.type),
        opts?.match,
        allEqual ? startLen - 1 : startLen
      );
    },
    block: (opts?: BlockQueryOpts) => {
      const sel = getSel();
      return readNodesHelper.blocks({
        ...(opts?.at === undefined && sel !== null ? { at: sel } : {}),
        mode: opts?.mode ?? 'lowest',
        ...opts,
      })[0];
    },
    blocks: (opts?: BlockQueryOpts) => {
      const at =
        opts?.at !== undefined
          ? opts.at
          : opts?.mode !== undefined || opts?.coverage !== undefined
            ? getSel()
            : undefined;
      return collectBlocks({
        at,
        getNode: read.node,
        getRootChildren: read.children,
        match: opts?.match,
        mode: opts?.mode,
        root:
          opts?.root ??
          (isObj(at)
            ? (explicitRootOf(at) ?? trySelectionRoot(at as any))
            : undefined),
        schema: getSchema(),
        types: extractFilterNodeTypes(opts?.type),
      });
    },
    byId: (id: string | undefined, root?: string) => {
      const hit = id
        ? findByKeyOrRefWithRoot(id, root ?? scopedRoot, true)
        : null;
      if (!hit || !isElementNode(hit.entry[0]) || hit.entry[0].id !== id) {
        return null;
      }
      const [node, path] = hit.entry;
      return {
        key: String(rt.getSession().getNodeKey(node)),
        node,
        path,
        ...optRoot(hit.root),
      };
    },
    byType: (type: any, opts?: ReadNodesOptions) =>
      extractFilterNodeTypes(type)?.size
        ? readNodesHelper
            .blocks({ ...opts, match: undefined, type })
            .map(([node, path]) => ({ node, path }))
        : [],
    children: (at?: Path | Selection | string, root?: string) => {
      if (isString(at)) return read.children(at);
      if (!Array.isArray(at) || !at.length) return read.children(root);
      const p = read.node(at, root);
      return isElementNode(p) ? p.children : [];
    },
    elementReadOnly: () => false,
    entries: nodesIter as ReadNodesHelper['entries'],
    find: (opts?: ReadNodesOptions) => collectNodes(withTextSel(opts, true))[0],
    first: (at?: Path | Selection) => {
      const p = Array.isArray(at) && at.length ? at : [0];
      const n = read.node(p);
      return n ? ([n, p] as const) : undefined;
    },
    fragment: (at?: Path | Selection) => read.fragment(at),
    get,
    isContent: (node: Descendant) =>
      !hasAuthoredDeleteMark(node) &&
      (!isElementNode(node) || !getSchema().isVoid(node.type)),
    isEmpty: (at?: Descendant | Path | Selection) => {
      if (!at) return !read.children().length;
      const node = Array.isArray(at)
        ? read.node(at)
        : 'children' in at || 'text' in at
          ? at
          : null;
      if (!node) return true;
      const schema = getSchema();
      const has = (c: Descendant): boolean =>
        isElementNode(c)
          ? schema.isVoid(c.type) || c.children.some(has)
          : c.text.length > 0;
      return !has(node);
    },
    isInline: (node: Descendant) =>
      isElementNode(node) && getSchema().isInline(node.type),
    isVoid: (node: Descendant) =>
      isElementNode(node) && getSchema().isVoid(node.type),
    last: () => {
      const kids = read.children();
      const idx = kids.length - 1;
      return idx >= 0 ? ([kids[idx], [idx]] as const) : undefined;
    },
    leaf: (at?: Path | Selection) => {
      const n = Array.isArray(at) ? read.node(at) : null;
      return isTextNode(n) ? n : null;
    },
    levels: nodesIter,
    next: noopUndef,
    parent: (at: Path | Descendant | NodeKey, root?: string) => {
      const r = Array.isArray(at) ? at : getPath(at, root);
      if (!r || r.length <= 1) return undefined;
      const p = r.slice(0, -1);
      const n = read.node(p, root);
      return isElementNode(n) ? ([n, p] as const) : undefined;
    },
    path: getPath,
    previous: noopUndef,
    some: (opts?: ReadNodesOptions) =>
      collectNodes(opts ? withTextSel(opts) : opts).length > 0,
    string: (at?: Path | Selection, root?: string) =>
      readTextString(read.node, read.children, nodesIter, at, root, (n) =>
        Boolean(n.childRoots && getSchema().isVoid(n.type))
      ),
    toArray: collectNodes,
  });

  const isSelectionInScope = selectionInScope(selectionRoot);
  const getOrderedEndpoints = () => {
    const view = rt.getProjectedRead();
    return isSelectionInScope(view)
      ? getOrderedSelectionEndpointsFromView(view)
      : null;
  };

  const edgePoint =
    (last: boolean) =>
    (target?: Path | Descendant, root?: string): Point | null => {
      const path =
        target === undefined || Array.isArray(target)
          ? (target ?? [])
          : getPath(target, root);
      if (!path) return null;
      const p = path.length
        ? [...path]
        : [last ? read.children(root).length - 1 : 0];
      if (p[0] < 0) return null;
      let cur = read.node(p, root);
      while (isElementNode(cur) && cur.children.length) {
        const i = last ? cur.children.length - 1 : 0;
        p.push(i);
        cur = cur.children[i];
      }
      return isTextNode(cur)
        ? {
            offset: last ? cur.text.length : 0,
            path: p,
            ...optRoot(root ?? scopedRoot),
          }
        : null;
    };
  const startPoint = edgePoint(false);
  const endPoint = edgePoint(true);

  const matchSelTarget = (target: any, intersect: boolean) => {
    const ep = getOrderedEndpoints();
    if (!ep) return false;
    if (Array.isArray(target)) {
      return (
        (intersect &&
          (pathStartsWith(ep.start.path, target) ||
            pathStartsWith(ep.end.path, target))) ||
        (pathCompare(ep.start.path, target) <= 0 &&
          pathCompare(target, ep.end.path) <= 0)
      );
    }
    if (isRangeLike(target)) {
      const [s, e] = orderRangePoints(target.anchor, target.focus);
      return (
        comparePoints(ep.start, intersect ? e : s) <= 0 &&
        comparePoints(intersect ? s : e, ep.end) <= 0
      );
    }
    return (
      isPointLike(target) &&
      comparePoints(ep.start, target) <= 0 &&
      comparePoints(target, ep.end) <= 0
    );
  };

  const getTextRange = () => {
    const sel = getSel();
    return sel?.kind === 'text'
      ? { anchor: sel.anchor, focus: sel.focus }
      : null;
  };

  const readSelectionHelper: ReadSelectionHelper = Object.assign(getSel, {
    contains: (t: any) => matchSelTarget(t, false),
    grid: (target?: unknown) => {
      const sel = (
        target !== undefined ? target : getSel()
      ) as Selection | null;
      if (sel?.kind !== 'grid') return null;
      const paths = 'paths' in sel ? sel.paths : undefined;
      return {
        ...sel,
        cellPaths:
          Array.isArray(paths) && paths.length
            ? validPaths(paths)
            : rectanglePaths(sel),
      };
    },
    intersects: (t: any) => matchSelTarget(t, true),
    isAcrossBlocks: () => {
      const ep = getOrderedEndpoints();
      return Boolean(ep && ep.start.path[0] !== ep.end.path[0]);
    },
    isAtBlockEnd: () => {
      const ep = getOrderedEndpoints();
      const end =
        ep &&
        ep.end.path.length > 1 &&
        endPoint(ep.end.path.slice(0, 1), ep.root);
      return Boolean(end && comparePoints(ep.end, end) === 0);
    },
    isCollapsed: () => {
      const sel = getSel();
      return sel?.kind !== 'text' || comparePoints(sel.anchor, sel.focus) === 0;
    },
    isExpanded: () => !readSelectionHelper.isCollapsed(),
    isValid: () => getSel() !== null,
    nodeMode: () => {
      const sel = getSel();
      return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
    },
    nodes: (opts?: Record<string, unknown>) => {
      const sel = getSel();
      if (sel?.kind !== 'node' && sel?.kind !== 'grid') return [];
      const root = explicitRootOf(opts) ?? explicitRootOf(sel);
      const match = isFunction(opts?.match) ? (opts.match as any) : undefined;
      return (sel.kind === 'grid' ? gridPaths(sel) : sel.paths).flatMap((p) => {
        const n = read.node(p, root);
        return n && (!match || match(n, p)) ? ([[n, p]] as const) : [];
      });
    },
    range: getTextRange,
    ranges: () => {
      const sel = getSel();
      if (sel?.kind === 'grid') {
        return readSelectionHelper.nodes().flatMap(([, p]) => {
          const anchor = startPoint(p, sel.root);
          const focus = anchor && endPoint(p, sel.root);
          return anchor && focus ? [{ anchor, focus }] : [];
        });
      }
      const r = getTextRange();
      return r ? [r] : [];
    },
    value: getSel,
  });

  const histQueries = historyQueryMethods(rt);
  const enclosingBlockPath = (leafPath: Path, root?: string): Path =>
    findAncestor(
      read.node,
      leafPath,
      root,
      null,
      (n) => !getSchema().isInline(n.type)
    )?.[1] ?? leafPath.slice(0, 1);

  const findAdjacentLeaf = (
    fromPath: Path,
    dirReverse: boolean,
    voids: boolean,
    root?: string
  ) => {
    const schema = getSchema();
    let crossedVoid = false;
    return findAdjacentNode(
      fromPath,
      dirReverse,
      (p) => readNodesHelper.children(p, root),
      (leaf, path) => [leaf, path, crossedVoid] as const,
      (el) =>
        !voids && schema.isVoid(el.type)
          ? ((crossedVoid = true), null)
          : undefined
    );
  };

  const resolveRangeEdgePoint = (
    loc: ReadLocation,
    edge: 'end' | 'start',
    root?: string
  ): Point | null => {
    if (isPointLike(loc)) {
      const r = root ?? loc.root;
      const leaf = read.node(loc.path, r);
      return isTextNode(leaf)
        ? {
            offset: clampLeafOffset(loc.offset, leaf),
            path: loc.path,
            ...optRoot(r),
          }
        : null;
    }
    if (isRangeLike(loc)) {
      const [start, end] = orderRangePoints(loc.anchor, loc.focus);
      return resolveRangeEdgePoint(
        edge === 'start' ? start : end,
        edge,
        root ?? loc.root ?? trySelectionRoot(loc)
      );
    }
    const p = Array.isArray(loc) ? loc : getPath(loc, root);
    const pt = p ? (edge === 'start' ? startPoint : endPoint)(p, root) : null;
    return pt && root !== undefined ? { ...pt, root } : pt;
  };

  const stepPoint = (
    reverse: boolean,
    target: ReadLocation,
    optsOrRoot?: string | PointStepOptions
  ): Point | null => {
    const opts = isString(optsOrRoot)
      ? { root: optsOrRoot }
      : (optsOrRoot ?? {});
    const targetRoot = opts.root ?? locationRoot(target);
    const unit = opts.unit ?? 'offset';
    const distance = Math.max(1, opts.distance ?? 1);
    const voids = Boolean(opts.voids);
    const withRoot = (pt: Point): Point => ({ ...pt, ...optRoot(targetRoot) });

    let origin = resolveRangeEdgePoint(
      target,
      reverse ? 'start' : 'end',
      targetRoot
    );
    if (!origin) {
      if (isPointLike(target) || isRangeLike(target)) return null;
      const p = Array.isArray(target) ? target : getPath(target, targetRoot);
      const adj = p?.length
        ? findAdjacentLeaf(p, reverse, voids, targetRoot)
        : null;
      return adj
        ? withRoot({ offset: reverse ? adj[0].text.length : 0, path: adj[1] })
        : null;
    }
    origin = { offset: origin.offset, path: origin.path };

    if (unit === 'offset' || unit === 'character') {
      const isChar = unit === 'character';
      let cur = origin;
      for (let s = 0; s < distance; s += 1) {
        const leaf = read.node(cur.path, targetRoot);
        if (!isTextNode(leaf)) return null;
        if (reverse ? cur.offset > 0 : cur.offset < leaf.text.length) {
          cur = {
            offset: isChar
              ? stepCharOffset(leaf.text, cur.offset, reverse)
              : cur.offset + (reverse ? -1 : 1),
            path: cur.path,
          };
          continue;
        }
        const adj = findAdjacentLeaf(cur.path, reverse, voids, targetRoot);
        if (!adj) return null;
        const [adjLeaf, adjPath, crossedVoid] = adj;
        const edge = reverse ? adjLeaf.text.length : 0;
        const sameBlock =
          isChar &&
          !crossedVoid &&
          pathCompare(
            enclosingBlockPath(cur.path, targetRoot),
            enclosingBlockPath(adjPath, targetRoot)
          ) === 0;
        cur = {
          offset:
            sameBlock && adjLeaf.text.length
              ? stepCharOffset(adjLeaf.text, edge, reverse)
              : edge,
          path: adjPath,
        };
      }
      return withRoot(cur);
    }

    const schema = getSchema();
    let d = 0;
    let best: Point | null = null;
    let curLeafPath: Path | null = origin.path;
    for (
      let firstBlock = true;
      curLeafPath && d <= distance;
      firstBlock = false
    ) {
      const blockPath = enclosingBlockPath(curLeafPath, targetRoot);
      const runs: Array<Array<readonly [TextNode, Path]>> = [];
      let curRun: Array<readonly [TextNode, Path]> = [];
      const flush = () => {
        if (curRun.length) {
          runs.push(curRun);
          curRun = [];
        }
      };
      const visit = (node: Descendant, path: Path) => {
        if (isTextNode(node)) curRun.push([node, path]);
        else if (
          (!voids && schema.isVoid(node.type)) ||
          (path.length > blockPath.length && !schema.isInline(node.type))
        ) {
          flush();
        } else node.children.forEach((child, i) => visit(child, [...path, i]));
      };
      const block = read.node(blockPath, targetRoot);
      if (block) visit(block, blockPath);
      flush();

      let edgePath: Path = curLeafPath;
      for (const run of reverse ? runs.reverse() : runs) {
        const segs: Array<readonly [Path, number, number, string]> = [];
        for (const [leaf, path] of run) {
          const cmp = firstBlock ? pathCompare(path, origin.path) : undefined;
          if (cmp !== undefined && (reverse ? cmp > 0 : cmp < 0)) continue;
          const s = cmp === 0 && !reverse ? origin.offset : 0;
          const e = cmp === 0 && reverse ? origin.offset : leaf.text.length;
          segs.push([
            path,
            s,
            e,
            cmp === 0 ? leaf.text.slice(s, e) : leaf.text,
          ]);
        }
        const firstSeg = segs[0];
        const lastSeg = segs.at(-1);
        if (!firstSeg || !lastSeg) continue;
        edgePath = reverse ? firstSeg[0] : lastSeg[0];

        const runPoints: Point[] =
          unit === 'line' || unit === 'block'
            ? (() => {
                const s = { offset: firstSeg[1], path: firstSeg[0] };
                const e = { offset: lastSeg[2], path: lastSeg[0] };
                return comparePoints(s, e) === 0
                  ? [s]
                  : reverse
                    ? [e, s]
                    : [s, e];
              })()
            : wordPositions(segs.map((s) => s[3]).join(''), reverse).map(
                (logical): Point => {
                  let consumed = 0;
                  for (let i = 0; i < segs.length; i += 1) {
                    const [path, start, endOff, text] = segs[i];
                    const end = consumed + text.length;
                    if (logical < end) {
                      return { offset: start + logical - consumed, path };
                    }
                    if (logical === end) {
                      return i === segs.length - 1 || !reverse
                        ? { offset: endOff, path }
                        : { offset: segs[i + 1][1], path: segs[i + 1][0] };
                    }
                    consumed = end;
                  }
                  return { offset: lastSeg[2], path: lastSeg[0] };
                }
              );

        for (const pt of runPoints) {
          if (d === 0) {
            d = 1;
            if (comparePoints(pt, origin) === 0) continue;
          }
          if (d > distance) break;
          best = pt;
          d += 1;
        }
        if (d > distance) break;
      }
      if (d > distance) break;
      curLeafPath =
        findAdjacentLeaf(edgePath, reverse, voids, targetRoot)?.[1] ?? null;
    }
    return best ? withRoot(best) : null;
  };

  function selectionSlice(selection: Selection | null): ContentSlice {
    const nodes = read.children(explicitRootOf(selection));
    if (selection?.kind === 'node') {
      return {
        content: selection.paths.flatMap((p) => {
          const n = getNodeAt(nodes, p);
          return n ? [cloneValue(n)] : [];
        }),
        openEnd: 0,
        openStart: 0,
      };
    }
    if (selection && (selection.kind === 'text' || !selection.kind)) {
      const { anchor, focus } = selection;
      if (comparePoints(anchor, focus)) {
        const { fragment, openEnd, openStart } = extractSlice(
          nodes,
          anchor,
          focus,
          getSchema()
        );
        return { content: fragment, openEnd, openStart };
      }
      const blk = nodes[anchor.path[0] ?? 0];
      return {
        content: blk ? [cloneValue(blk)] : [],
        openEnd: 0,
        openStart: 0,
      };
    }
    return {
      content: cloneValue(nodes),
      openEnd: 0,
      openStart: 0,
    };
  }

  Object.assign(read, {
    fragment: (at?: Selection | Path) => {
      const target = at ?? getSel();
      if (Array.isArray(target)) {
        if (!target.length) return read.children();
        const n = read.node(target);
        return n ? [cloneValue(n)] : [];
      }
      return target
        ? selectionSlice(target as Selection).content
        : read.children();
    },
    history: Object.assign(
      (): HistoryReadSnapshot =>
        rt.getHistoryPort()?.getSnapshot?.() ?? {
          pending: histQueries.pending,
          redos: [],
          undos: [],
        },
      histQueries
    ),
    index: <T>(
      index: {
        readonly compute?: (ctx: any, arg?: any) => T;
        readonly equals?: (a: any, b: any) => boolean;
      },
      arg?: any
    ): T => {
      if (!isFunction(index?.compute)) return undefined as T;
      const session = rt.getSession();
      const argCache = getOrInit(
        getOrInit((indexCache ??= new WeakMap()), session, () => new Map()),
        index,
        (): IndexArgCache => [new WeakMap(), new Map()]
      );
      const cache = isObj(arg) || isFunction(arg) ? argCache[0] : argCache[1];
      const prev = cache.get(arg);
      const { readEpoch, version } = session;
      const pv = rt.isProjected() ? rt.getProjectedRead() : undefined;
      if (
        prev &&
        prev[0] === version &&
        prev[1] === readEpoch &&
        (!pv || prev[2] === pv)
      ) {
        return prev[3] as T;
      }
      const next = index.compute(read, arg);
      const value =
        prev && isFunction(index.equals) && index.equals(prev[3], next)
          ? (prev[3] as T)
          : next;
      cache.set(arg, [version, readEpoch, pv, value]);
      return value;
    },
    marks: () => {
      const view = rt.getProjectedRead();
      if (!isSelectionInScope(view)) return null;
      const sel = view.selection;
      const cells = selectedCells(sel, read.node);
      if (cells) {
        let shared: Record<string, unknown> | undefined;
        for (const at of cells.paths) {
          for (const [leaf] of collectNodes({
            at,
            match: isTextNode,
            root: cells.root,
          })) {
            if (!shared) shared = extractLeafMarks(leaf) ?? {};
            else {
              for (const k of Object.keys(shared)) {
                if (!sameValue(leaf[k], shared[k])) delete shared[k];
              }
            }
            if (!Object.keys(shared).length) return shared;
          }
        }
        return shared ?? {};
      }
      if (view.storedMarks !== null) return view.storedMarks;
      if (sel?.kind !== 'text') return null;
      if (pathCompare(sel.anchor.path, sel.focus.path) === 0) {
        return extractLeafMarks(read.node(sel.anchor.path, sel.root));
      }
      const [start, end] = orderRangePoints(sel.anchor, sel.focus);
      return extractLeafMarks(
        findFirstRangeLeaf(
          collectNodes({ at: sel, root: sel.root }),
          start,
          end
        ) ?? read.node(start.path, sel.root)
      );
    },
    nodes: readNodesHelper,
    points: {
      after: (target: ReadLocation, opts?: string | PointStepOptions) =>
        stepPoint(false, target, opts),
      before: (target: ReadLocation, opts?: string | PointStepOptions) =>
        stepPoint(true, target, opts),
      end: endPoint,
      start: startPoint,
    },
    ranges: {
      get: (
        anchorOrAt?: ReadLocation,
        focusOrRoot?: ReadLocation | null,
        rootArg?: string
      ) =>
        resolveRangeShared(anchorOrAt, focusOrRoot, rootArg, {
          fallbackRoot: (pt) => pt.root,
          getEdge: (target, isEnd, r) => {
            const pt = (isEnd ? endPoint : startPoint)(
              (target as Path | Descendant | undefined) ?? [],
              r
            );
            return pt && r !== undefined ? { ...pt, root: r } : pt;
          },
          getNode: read.node,
          hasRoot: (name) => Object.hasOwn(rt.getProjectedRead().roots, name),
          isRootName: (name) => !findByKeyOrRef(name, rootArg),
        }),
    },
    roots: () => {
      const projected = rt.getProjectedRead();
      const rootNames = Object.keys(projected.roots);
      if (!rootNames.length) return [];
      const session = rt.getSession();
      countWork('orderedRoots', rootNames.length);
      const owners = new Map<
        string,
        Array<{
          readonly key: NodeKey;
          readonly path: Path;
          readonly root: string;
          readonly slot: string;
        }>
      >(rootNames.map((name) => [name, []]));
      const seen = new Set<string>();
      visitAllRootRefs(
        projected.children,
        projected.roots,
        (target, n, slot, owner, p) => {
          countWork('ownerPathWalks');
          const list = owners.get(target);
          const ownerRoot = owner ?? 'main';
          const sig = `${target}:${ownerRoot}:${slot}:${p}`;
          if (list && !seen.has(sig)) {
            seen.add(sig);
            list.push({
              key: session.getNodeKey(n),
              path: p,
              root: ownerRoot,
              slot,
            });
          }
          return false;
        },
        true
      );
      return rootNames.map((root) => ({
        owners: owners.get(root) ?? [],
        root,
      }));
    },
    selection: readSelectionHelper,
    slice: {
      export: ({ at }: { at?: Selection } = {}): ContentSlice => {
        const selection =
          at && !at.kind ? { ...at, kind: 'text' as const } : (at ?? getSel());
        const slice = withReadMw('slice.export', { selection }, () =>
          selectionSlice(selection)
        );
        const source = read.value().roots ?? {};
        const roots: Record<string, readonly Descendant[]> = { ...slice.roots };
        const collect = (nodes: readonly Descendant[]) => {
          findElement(nodes, (node) => {
            for (const key of Object.values(node.childRoots ?? {})) {
              if (
                isString(key) &&
                isSafeObjectKey(key) &&
                Object.hasOwn(source, key) &&
                !Object.hasOwn(roots, key)
              ) {
                collect((roots[key] = cloneValue(source[key])));
              }
            }
            return null;
          });
        };
        collect(slice.content);
        return Object.keys(roots).length ? { ...slice, roots } : slice;
      },
      fitContent: (
        input: unknown,
        options?: {
          readonly parent?: ElementNode | string;
          readonly parentType?: string;
        }
      ): readonly Descendant[] => {
        const schema = getSchema();
        const raw: readonly Descendant[] = Array.isArray(input)
          ? input
          : isObj(input) && Array.isArray(input.content)
            ? (input.content as readonly Descendant[])
            : [];
        const fit = (
          nodes: readonly Descendant[],
          target: string
        ): Descendant[] => {
          const out: Descendant[] = [];
          const pending: Descendant[] = [];
          const flush = () => {
            if (!pending.length) return;
            const w = schema.createDefaultChild(target);
            out.push(
              ...(isElementNode(w)
                ? [{ ...cloneValue(w), children: pending.splice(0) }]
                : pending.splice(0))
            );
          };
          const allowsText = schema.allowsElementType(target, 'text');
          const expectsBlock = !allowsText && schema.isBlockContent(target);
          for (const n of nodes) {
            const leaf = isTextNode(n);
            const allow = leaf
              ? allowsText
              : schema.allowsElementType(target, n.type);
            if (leaf || schema.isInline(n.type)) {
              const copy = leaf
                ? cloneValue(n)
                : { ...cloneValue(n), children: fit(n.children, n.type) };
              if (allow) out.push(copy);
              else if (expectsBlock) pending.push(copy);
            } else {
              flush();
              if (allow) {
                out.push({
                  ...cloneValue(n),
                  children: schema.isVoid(n.type)
                    ? cloneValue(n.children)
                    : fit(n.children, n.type),
                });
              } else out.push(...fit(n.children, target));
            }
          }
          flush();
          return out;
        };
        return fit(
          raw,
          options?.parentType ??
            (isString(options?.parent)
              ? options.parent
              : (options?.parent?.type ?? 'root'))
        );
      },
    },
    text: {
      string: (at?: Path | Selection, root?: string) =>
        withReadMw('text.string', { at, root }, (r: unknown) =>
          isObj(r) && !Array.isArray(r)
            ? readNodesHelper.string(r.at as any, r.root as any)
            : readNodesHelper.string(at, root)
        ),
    },
    transfer: {
      check: (
        input?: unknown,
        options?: { readonly intent?: 'copy' | 'move' }
      ) =>
        rt.isWriteBlocked()
          ? { admitted: false, reason: 'read-only-target' }
          : withReadMw('transfer.check', input, (resolved) => {
              if (resolved == null) return { admitted: true };
              const plan = evaluateTransferPlan(
                rt,
                read,
                resolved,
                options?.intent ?? 'move'
              );
              return plan.admitted
                ? {
                    admitted: true,
                    to: plan.text
                      ? { point: plan.text.point }
                      : plan.targetEdge,
                  }
                : { admitted: false, reason: plan.reason };
            }),
      nodes: (opts?: Record<string, unknown>) =>
        withReadMw('transfer.nodes', opts, (): readonly NodeKey[] => {
          if (rt.isDestroyed()) return [];
          const sel = getSel();
          const selRoot = explicitRootOf(sel);
          const nodeArg = opts?.node;
          let targetRoot =
            explicitRootOf(opts) ??
            (nodeArg === undefined ? (selRoot ?? scopedRoot) : scopedRoot);
          let resolvedPath: Path | null = null;
          if (nodeArg !== undefined) {
            if (Array.isArray(nodeArg)) resolvedPath = nodeArg as Path;
            else {
              const hit = findByKeyOrRefWithRoot(nodeArg, targetRoot);
              if (hit) {
                resolvedPath = hit.entry[1];
                targetRoot ??= hit.root;
              }
            }
            if (!resolvedPath) return [];
          }
          const selPaths =
            sel?.kind === 'node' &&
            (selRoot ?? 'main') === (targetRoot ?? 'main')
              ? readSelectionHelper.nodes(optRoot(targetRoot)).map(([, p]) => p)
              : [];
          const rawPaths = resolvedPath
            ? selPaths.some((p) => pathCompare(p, resolvedPath) === 0)
              ? selPaths
              : [resolvedPath]
            : selPaths.length
              ? selPaths
              : sel?.kind === 'text'
                ? readNodesHelper
                    .blocks({ at: sel, mode: 'lowest', ...optRoot(targetRoot) })
                    .map(([, p]) => p)
                : sel?.kind === 'grid'
                  ? [sel.tablePath]
                  : [];
          return dedupeNodeSelectionPaths(rawPaths).flatMap((p) => {
            const node = read.node(p, targetRoot);
            const key = isElementNode(node) ? read.key(node, targetRoot) : null;
            return key !== null ? [key] : [];
          });
        }),
    },
    unique: {
      holder: (
        property: string,
        value: unknown,
        opts?: { readonly root?: string }
      ) => {
        countWork('unique.holderQuery');
        if (rt.isDestroyed() || value === undefined) return null;
        const session = rt.getSession();
        const lookupInRoot = (rootName: string | undefined) => {
          const propMap = ensurePropMap(
            getRootNodeLookupIndex(rootName ?? 'main', session),
            property
          );
          let match = propMap.get(value);
          if (!match && isObj(value)) {
            for (const [cand, entry] of propMap) {
              if (sameValue(cand, value)) {
                match = entry;
                break;
              }
            }
          }
          return match
            ? Object.freeze({
                key: session.getNodeKey(match[0]),
                path: match[1],
                root: rootName ?? 'main',
              })
            : null;
        };
        return opts?.root !== undefined
          ? lookupInRoot(normRoot(opts.root))
          : (lookupInRoot(undefined) ?? searchRoots(rt, lookupInRoot));
      },
    },
  });
  Object.defineProperty(read, 'schema', {
    configurable: true,
    enumerable: true,
    get: getSchema,
  });
  return read;
}

interface TransferMovePlan {
  readonly admitted: true;
  readonly fromRoot: string | undefined;
  readonly moves: ReadonlyArray<{ readonly from: Path; readonly to: Path }>;
  readonly sideDrop?: {
    readonly column?: { readonly path: Path; readonly weight: number };
    readonly side: 'end' | 'start';
    readonly targetEntry: readonly [ElementNode, Path];
  };
  readonly sourceEntries: ReadonlyArray<readonly [ElementNode, Path]>;
  readonly targetEdge?: {
    readonly edge: 'after' | 'before' | 'inside';
    readonly key: NodeKey | null;
    readonly path: Path;
  };
  readonly targetRoot: string | undefined;
  readonly text?: {
    readonly point: Point;
    readonly range: RangeLike;
    readonly slice?: ContentSlice;
    readonly value: string;
  };
}

export type TransferPlanResult =
  | TransferMovePlan
  | { readonly admitted: false; readonly reason: string };

const fail = (reason: string): TransferPlanResult => ({
  admitted: false,
  reason,
});
const hasColumnGroup = (node: Descendant) =>
  findElement([node], (n) => (n.type === 'columnGroup' ? true : null)) !== null;

export function evaluateTransferPlan(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  rawInput: unknown,
  defaultIntent: 'copy' | 'move' = 'move',
  execute = false
): TransferPlanResult {
  if (rt.isDestroyed()) return fail('destroyed');
  if (rt.isWriteBlocked()) return fail('read-only-target');
  const input = asObject(rawInput) ?? {};
  const intent: 'copy' | 'move' =
    !execute && input.intent === 'copy' ? 'copy' : defaultIntent;
  const explicitRoot = normRoot(input.root);
  const scoped = normRoot(rt.scopedRoot);
  let targetRoot =
    explicitRoot ?? normRoot(explicitRootOf(read.selection())) ?? scoped;

  const findEntry = (
    key: unknown,
    pref: string | undefined
  ): readonly [ElementNode, Path, string | undefined] | null => {
    if (key == null) return null;
    const lookup = (r?: string) => {
      const e = read.nodes.get(key as NodeKey, r);
      return e && isElementNode(e[0]) ? ([e[0], e[1], r] as const) : null;
    };
    return (
      lookup(pref) ?? (pref === undefined ? searchRoots(rt, lookup) : null)
    );
  };

  const editor = rt.getEditor();
  const { from: sourceEditor } = input;
  const hasSource = isObj(sourceEditor) && 'read' in sourceEditor;
  const source = hasSource
    ? EDITOR_INTERNALS.get(sourceEditor as any)
    : undefined;
  const copyFrom =
    source && intent === 'copy' && isRangeLike(input.range)
      ? (sourceEditor as typeof editor)
      : undefined;
  if (hasSource && (sourceEditor as unknown) !== editor) {
    const owner = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
    if (
      !source ||
      (!copyFrom && (source.parentEditor ?? sourceEditor) !== owner) ||
      source.isDestroyed() ||
      (intent === 'move' && source.isReadOnly?.())
    ) {
      return fail('policy');
    }
  }
  if (source && !copyFrom) targetRoot = normRoot(source.getViewFlags().root);

  const checkVetoes = (
    editors: ReadonlyArray<typeof editor>,
    ctx: Record<string, unknown>
  ) =>
    editors.some((ed) =>
      collectContributions(ed, 'transfer.veto').some((v) => v(ctx, editor))
    );

  const failPolicy = () => fail('policy');
  const failTarget = () => fail('target-missing');
  const failSource = () => fail('source-missing');

  if (isRangeLike(input.range)) {
    const from = copyFrom ?? editor;
    const srcRead = from.read;
    const { anchor, focus, root } = input.range;
    const fromRoot = normRoot(
      root ??
        anchor.root ??
        focus.root ??
        (copyFrom ? srcRead.view.root() : targetRoot)
    );
    if (
      [anchor.root, focus.root, root, copyFrom?.read.view.root()].some(
        (r) => r !== undefined && normRoot(r) !== fromRoot
      )
    ) {
      return failPolicy();
    }
    const [start, last] = orderRangePoints(anchor, focus);
    const valid = (pt: Point, r?: string, rdr = read) => {
      const leaf = rdr.node(pt.path, r);
      return (
        isTextNode(leaf) &&
        Number.isSafeInteger(pt.offset) &&
        pt.offset >= 0 &&
        pt.offset <= leaf.text.length
      );
    };
    if (!valid(start, fromRoot, srcRead) || !valid(last, fromRoot, srcRead)) {
      return failSource();
    }
    const end =
      !last.offset && pathCompare(start.path, last.path) !== 0
        ? (srcRead.points.before(last, { root: fromRoot }) ?? last)
        : last;
    const range = { anchor: start, focus: end, root: fromRoot };
    const value = srcRead.text.string({ kind: 'text', ...range }, fromRoot);
    if (!value) return failSource();
    const to = asObject(input.to) as
      | { edge?: string; key?: NodeKey; point?: Point }
      | undefined;
    let point = to?.point;
    if (!point && to?.key) {
      const target = findEntry(to.key, targetRoot);
      if (target) {
        targetRoot = target[2];
        point = read.points[to.edge === 'before' ? 'start' : 'end'](
          target[1],
          targetRoot
        );
      }
    }
    if (!isPointLike(point)) return failTarget();
    targetRoot = normRoot(point.root ?? targetRoot);
    if (!valid(point, targetRoot)) return failTarget();
    const parent = point.path.slice(0, -1);
    if (
      checkVetoes(from === editor ? [editor] : [editor, from], {
        edge: 'inside',
        execute,
        from,
        fromRoot,
        intent,
        payload: { kind: 'text', range },
        relation: from === editor ? 'document' : 'foreign',
        target: [read.node(parent, targetRoot), parent],
        targetRoot,
      })
    ) {
      return failPolicy();
    }
    if (
      intent === 'move' &&
      fromRoot === targetRoot &&
      comparePoints(start, point) <= 0 &&
      comparePoints(point, end) <= 0
    ) {
      return fail('inside-source');
    }
    const lastBlock = srcRead.node([end.path[0]], fromRoot);
    const slice =
      start.path[0] !== end.path[0] &&
      isElementNode(lastBlock) &&
      srcRead.schema.getElementSlicePolicy?.(lastBlock.type)?.endMatter
        ? srcRead.slice.export({ at: { kind: 'text', ...range } })
        : undefined;
    return {
      admitted: true,
      fromRoot,
      moves: [],
      sourceEntries: [],
      targetRoot,
      text: { point, range, slice, value },
    };
  }

  const rawEntries: Array<readonly [ElementNode, Path]> = [];
  if (Array.isArray(input.nodes)) {
    for (const key of input.nodes) {
      const found = findEntry(key, targetRoot);
      if (!found) return failSource();
      targetRoot ??= found[2];
      rawEntries.push([found[0], found[1]]);
    }
  } else {
    for (const key of read.transfer.nodes(optRoot(targetRoot))) {
      const found = read.nodes.get(key, targetRoot);
      if (found && isElementNode(found[0])) {
        rawEntries.push([found[0], found[1]]);
      }
    }
  }
  if (!rawEntries.length) return failSource();

  const byPath = new Map(rawEntries.map((e) => [e[1].join(','), e]));
  const sourceEntries = dedupeNodeSelectionPaths(
    rawEntries.map(([, p]) => p)
  ).flatMap((p) => {
    const entry = byPath.get(p.join(','));
    return entry ? [entry] : [];
  });

  const fromRoot = targetRoot;
  const { pluginsByKey, schema } = editor.kit;
  const prefixLen = (path: Path) => {
    const p = read.node(path, targetRoot);
    return isElementNode(p)
      ? (schema.nodes.get(p.type)?.contentPrefix?.length ?? 0)
      : 0;
  };
  if (
    sourceEntries.some(
      ([, p]) => p.length > 1 && (p.at(-1) ?? 0) < prefixLen(p.slice(0, -1))
    )
  ) {
    return fail('schema');
  }
  const sourceNodes = sourceEntries.map(([node]) => node);
  const parentKeys = sourceEntries.map(([, p]) =>
    p.length > 1 ? read.key(p.slice(0, -1), targetRoot) : null
  );
  const runVetoes = (
    edge: 'after' | 'before' | 'inside',
    target: readonly [ElementNode, Path],
    side?: 'end' | 'start'
  ) =>
    checkVetoes([editor], {
      edge,
      execute,
      from: editor,
      fromRoot,
      intent,
      payload: { kind: 'nodes', nodes: sourceNodes, parentKeys },
      relation: 'document',
      side,
      target,
      targetRoot,
    });
  const blockedRootMove = (parent: Path) =>
    intent === 'move' && !parent.length && isSetContentRoot(rt, targetRoot);
  const admit = (
    edge: 'after' | 'before' | 'inside',
    node: ElementNode,
    path: Path,
    moves: TransferMovePlan['moves'],
    sideDrop?: TransferMovePlan['sideDrop']
  ): TransferMovePlan => ({
    admitted: true,
    fromRoot,
    moves,
    ...(sideDrop ? { sideDrop } : {}),
    sourceEntries,
    targetEdge: { edge, key: read.key(node, targetRoot), path },
    targetRoot,
  });

  const { to } = input;
  if (to === undefined) {
    return runVetoes('after', sourceEntries[0])
      ? failPolicy()
      : { admitted: true, fromRoot, moves: [], sourceEntries, targetRoot };
  }
  if (to === 'next' || to === 'previous') {
    const [parentPath, firstIdx] = parentAndIndex(sourceEntries[0][1]);
    const lastIdx = sourceEntries.at(-1)?.[1].at(-1) ?? 0;
    if (
      lastIdx - firstIdx + 1 !== sourceEntries.length ||
      blockedRootMove(parentPath) ||
      sourceEntries.some(
        ([, p]) =>
          p.length !== parentPath.length + 1 ||
          pathCompare(p.slice(0, -1), parentPath) !== 0
      )
    ) {
      return failPolicy();
    }
    const siblings = read.nodes.children(parentPath, targetRoot);
    const isPrev = to === 'previous';
    const edge: 'after' | 'before' = isPrev ? 'before' : 'after';
    if (isPrev ? firstIdx <= 0 : lastIdx >= siblings.length - 1) {
      return fail(runVetoes(edge, sourceEntries[0]) ? 'policy' : 'no-op');
    }
    const delta = isPrev ? -1 : 1;
    const targetIdx = (isPrev ? firstIdx : lastIdx) + delta;
    const sibling = siblings[targetIdx];
    const targetPath = [...parentPath, targetIdx];
    if (!isElementNode(sibling)) return failTarget();
    if (runVetoes(edge, [sibling, targetPath])) return failPolicy();
    return admit(
      edge,
      sibling,
      targetPath,
      sourceEntries.map((_, k) => {
        const idx = firstIdx + (isPrev ? k : sourceEntries.length - 1 - k);
        return { from: [...parentPath, idx], to: [...parentPath, idx + delta] };
      })
    );
  }

  if (!isObj(to)) return failTarget();
  const toRec = to as {
    readonly edge?: 'after' | 'before' | 'inside';
    readonly key?: NodeKey;
    readonly path?: Path;
    readonly side?: 'end' | 'start';
  };
  if (source) targetRoot = explicitRoot ?? scoped;
  let targetEntry: readonly [ElementNode, Path] | null = null;
  if (Array.isArray(toRec.path)) {
    const n = read.node(toRec.path, targetRoot);
    if (isElementNode(n)) targetEntry = [n, toRec.path];
  } else if (toRec.key !== undefined) {
    const found = findEntry(toRec.key, targetRoot);
    if (found) {
      targetEntry = [found[0], found[1]];
      targetRoot = found[2];
    }
  }
  if (!targetEntry) return failTarget();
  const [targetNode, targetPath] = targetEntry;
  const sameRoot = fromRoot === targetRoot;
  if (
    intent === 'move' &&
    sameRoot &&
    sourceEntries.some(([, p]) => pathStartsWith(targetPath, p))
  ) {
    return fail('inside-source');
  }
  const column = read.nodes.above({
    at: targetPath,
    root: targetRoot,
    type: 'column',
  });
  if (column && sourceNodes.some(hasColumnGroup)) return failPolicy();

  if (toRec.side === 'start' || toRec.side === 'end') {
    if (hasColumnGroup(targetNode) || sourceNodes.some(hasColumnGroup)) {
      return failPolicy();
    }
    let join: { path: Path; weight: number } | undefined;
    if (column) {
      const path = column[1];
      const groupPath = path.slice(0, -1);
      const group = read.node(groupPath, targetRoot);
      const live = isElementNode(group)
        ? group.children.filter((n) => !hasAuthoredDeleteMark(n))
        : [];
      if (
        !isElementNode(group) ||
        group.type !== 'columnGroup' ||
        !read.nodes.isContent(column[0]) ||
        live.length >= 5 ||
        (sameRoot &&
          sourceEntries.some(([, src]) => pathStartsWith(src, groupPath)))
      ) {
        return failPolicy();
      }
      join = {
        path,
        weight:
          live.reduce(
            (s, col) => s + (isNumber(col.width) ? col.width : 1),
            0
          ) / live.length,
      };
    } else if (targetNode.listType && isNumber(targetNode.indent)) {
      const [tp, ti] = parentAndIndex(targetPath);
      const next = read.node([...tp, ti + 1], targetRoot);
      if (isNumber(next?.indent) && next.indent > targetNode.indent) {
        return failPolicy();
      }
    }
    if (
      !(
        pluginsByKey.has('columnGroup') ||
        pluginsByKey.has('column') ||
        (schema.element('columnGroup') && schema.element('column'))
      ) ||
      !targetPath.length ||
      NON_COLUMN_WRAPPABLE.has(targetNode.type) ||
      blockedRootMove(targetPath.slice(0, -1)) ||
      sourceEntries.some(
        ([n, p]) =>
          NON_COLUMN_WRAPPABLE.has(n.type) ||
          (sameRoot && pathStartsWith(p, targetPath))
      ) ||
      findAncestor(
        read.node,
        targetPath,
        targetRoot,
        null,
        (anc) =>
          TABLE_BOUNDARY_TYPES.has(anc.type) ||
          (!join && (anc.type === 'column' || anc.type === 'columnGroup'))
      )
    ) {
      return failPolicy();
    }
    const sideEdge: 'after' | 'before' =
      toRec.side === 'start' ? 'before' : 'after';
    return runVetoes(sideEdge, targetEntry, toRec.side)
      ? failPolicy()
      : admit(sideEdge, targetNode, targetPath, [], {
          column: join,
          side: toRec.side,
          targetEntry,
        });
  }

  const edge: 'after' | 'before' | 'inside' =
    toRec.edge === 'before' || toRec.edge === 'inside' ? toRec.edge : 'after';
  const destParent = edge === 'inside' ? targetPath : targetPath.slice(0, -1);
  if (blockedRootMove(destParent) || runVetoes(edge, targetEntry)) {
    return failPolicy();
  }
  const insertIdx =
    edge === 'inside'
      ? targetNode.children.length
      : (targetPath.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);
  if (destParent.length) {
    const parent = read.node(destParent, targetRoot);
    if (
      !isElementNode(parent) ||
      insertIdx < prefixLen(destParent) ||
      sourceNodes.some((n) => !schema.canInsert(parent.type, n.type))
    ) {
      return fail('schema');
    }
  }
  if (intent === 'copy') {
    return admit(edge, targetNode, targetPath, []);
  }
  if (!sameRoot) {
    return admit(
      edge,
      targetNode,
      targetPath,
      sourceEntries
        .slice()
        .reverse()
        .map(([, from]) => ({ from, to: [...destParent, insertIdx] }))
    );
  }
  const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
  const currentPaths: Path[] = sourceEntries.map(([, p]) => p.slice());
  const landing: number[] = destParent.slice();
  let nextInsert = insertIdx;
  for (let i = 0; i < currentPaths.length; i += 1) {
    const from = currentPaths[i];
    const [parent, fromIndex] = parentAndIndex(from);
    if (pathCompare(parent, landing) === 0 && fromIndex < nextInsert) {
      nextInsert -= 1;
    }
    if (pathStartsWith(landing, parent) && landing[parent.length] > fromIndex) {
      landing[parent.length] -= 1;
    }
    const destination = [...landing, nextInsert];
    nextInsert += 1;
    if (pathCompare(from, destination) === 0) continue;
    moves.push({ from, to: destination });
    for (let j = i + 1; j < currentPaths.length; j += 1) {
      currentPaths[j] =
        mapPath(currentPaths[j], { from, kind: 'moveNode', to: destination }) ??
        currentPaths[j];
    }
  }
  return intent === 'move' && !moves.length
    ? fail('no-op')
    : admit(edge, targetNode, targetPath, moves);
}
