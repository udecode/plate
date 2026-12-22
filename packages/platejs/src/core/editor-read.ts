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
  readTextMarks,
  selectionInScope,
} from './kernel-read';
import { createNodeLookup } from './node-index';
import {
  collectBlocks,
  enclosingBlockPath,
  extractFilterNodeTypes,
  findAncestor,
  findEdgeTextPointIn,
  fitNodesToParent,
  isEmptyNode,
  queryBounds,
  readTextString,
  resolveAboveStart,
  stepTextPoint,
  walkNodeEntries,
  withTextSelectionAt,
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
  validPaths,
} from './selected-cells';
import { explicitRootOf, trySelectionRoot } from './selection-root';
import { mapPath, normalizeMappedRoot as normRoot } from './step-mapping';
import type { ContentSlice } from './tree-api';
import {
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
} from './types';
import { isElementNode, isTextNode } from './types';
import { findFirstRangeLeaf } from './verbs/marks';
import { resolveRangeShared } from './verbs/nodes';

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

const locationRoot = (t: unknown) =>
  isPointLike(t)
    ? t.root
    : isRangeLike(t)
      ? (t.root ?? trySelectionRoot(t))
      : undefined;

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

function getOrderedSelectionEndpointsFromView(view: ReadView): {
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

export function findElementEntry(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  key: unknown,
  pref?: string
): readonly [ElementNode, Path, string | undefined] | null {
  if (key == null) return null;
  const lookup = (r?: string) => {
    const e = read.nodes.get(key as NodeKey, r);
    return e && isElementNode(e[0]) ? ([e[0], e[1], r] as const) : null;
  };
  return lookup(pref) ?? (pref === undefined ? searchRoots(rt, lookup) : null);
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

const SURFACE_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<object, EditorSurfaceRuntime>();

export function createEditorRead(
  rt: EditorSurfaceRuntime,
  selectionRoot = rt.scopedRoot
): EditorRead {
  const { scopedRoot } = rt;
  const read = createKernelRead(rt, selectionRoot);
  SURFACE_RUNTIMES.set(read, rt);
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

  const walkNodes = (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> => {
    const rawAt = opts?.at;
    const root =
      opts?.root ?? (!Array.isArray(rawAt) ? explicitRootOf(rawAt) : undefined);
    return walkNodeEntries(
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
    );
  };

  const nodesIter = function* (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    if (opts?.reverse) yield* [...walkNodes(opts)].reverse();
    else yield* walkNodes(opts);
  };
  const collectNodes = (opts?: ReadNodesOptions) => [...nodesIter(opts)];

  const getSel = read.selection;
  const withTextSel = (opts?: ReadNodesOptions, checkRoot = false) =>
    withTextSelectionAt(opts, getSel(), normRoot, checkRoot);

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    above: (opts?: ReadNodesOptions) => {
      const rawAt = opts?.at !== undefined ? opts.at : getSel();
      const isKey = isNumber(rawAt) || isString(rawAt);
      const hit = isKey ? findByKeyOrRefWithRoot(rawAt, opts?.root) : undefined;
      const start = resolveAboveStart(rawAt, hit?.entry[1]);
      return start
        ? findAncestor(
            read.node,
            start.path,
            isKey ? hit?.root : (opts?.root ?? explicitRootOf(rawAt)),
            extractFilterNodeTypes(opts?.type),
            opts?.match,
            start.start
          )
        : undefined;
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
    children: (at?: Path | Selection | string, root?: string) =>
      isString(at)
        ? read.children(at)
        : !Array.isArray(at) || !at.length
          ? read.children(root)
          : (() => {
              const p = read.node(at, root);
              return isElementNode(p) ? p.children : [];
            })(),
    elementReadOnly: () => false,
    entries: nodesIter as ReadNodesHelper['entries'],
    find: (opts?: ReadNodesOptions) =>
      nodesIter(withTextSel(opts, true)).next().value,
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
      return !node || isEmptyNode(node, (c) => getSchema().isVoid(c.type));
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
      const p = r && r.length > 1 ? r.slice(0, -1) : null;
      const n = p && read.node(p, root);
      return p && isElementNode(n) ? ([n, p] as const) : undefined;
    },
    path: getPath,
    previous: noopUndef,
    some: (opts?: ReadNodesOptions) =>
      !nodesIter(opts ? withTextSel(opts) : opts).next().done,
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
      return path
        ? findEdgeTextPointIn(
            read.node,
            read.children,
            path,
            last,
            root,
            undefined,
            root ?? scopedRoot
          )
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

  const resolveRange = (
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
    });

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
    const schema = getSchema();

    const resolvedRange = resolveRange(target, undefined, targetRoot);
    const origin: Point | null = resolvedRange
      ? orderRangePoints(resolvedRange.anchor, resolvedRange.focus)[
          reverse ? 0 : 1
        ]
      : null;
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
    const originPt: Point = { offset: origin.offset, path: origin.path };

    if (unit === 'offset' || unit === 'character') {
      const isChar = unit === 'character';
      const next = stepTextPoint(originPt, distance, reverse, {
        advanceAcrossLeaves: isChar,
        enclosingBlock: (p) =>
          enclosingBlockPath(read.node, schema, p, targetRoot),
        findNextLeaf: (p) => findAdjacentLeaf(p, reverse, voids, targetRoot),
        getNode: (p) => read.node(p, targetRoot),
        stepOffset: (text, off) =>
          isChar
            ? stepCharOffset(text, off, reverse)
            : off + (reverse ? -1 : 1),
      });
      return next ? withRoot(next) : null;
    }

    const isSpan = unit === 'line' || unit === 'block';
    let d = 0;
    let best: Point | null = null;
    let curLeafPath: Path | null = originPt.path;
    for (let first = true; curLeafPath && d <= distance; first = false) {
      const blockPath = enclosingBlockPath(
        read.node,
        schema,
        curLeafPath,
        targetRoot
      );
      const block = read.node(blockPath, targetRoot);
      let edgePath: Path = curLeafPath;
      const runs: Array<Array<readonly [Path, number, number, string]>> = [];
      let segs: Array<readonly [Path, number, number, string]> = [];
      const flush = () => {
        if (segs.length) {
          runs.push(segs);
          segs = [];
        }
      };
      const visit = (node: Descendant, path: Path) => {
        if (isTextNode(node)) {
          const cmp = first ? pathCompare(path, originPt.path) : undefined;
          if (cmp !== undefined && (reverse ? cmp > 0 : cmp < 0)) return;
          const s = cmp === 0 && !reverse ? originPt.offset : 0;
          const e = cmp === 0 && reverse ? originPt.offset : node.text.length;
          segs.push([
            path,
            s,
            e,
            isSpan ? '' : cmp === 0 ? node.text.slice(s, e) : node.text,
          ]);
        } else if (
          (!voids && schema.isVoid(node.type)) ||
          (path.length > blockPath.length && !schema.isInline(node.type))
        ) {
          flush();
        } else {
          node.children.forEach((child, i) => visit(child, [...path, i]));
        }
      };
      if (block) visit(block, blockPath);
      flush();

      for (const rSegs of reverse ? runs.reverse() : runs) {
        const firstSeg = rSegs[0];
        const lastSeg = rSegs.at(-1) ?? firstSeg;
        edgePath = (reverse ? firstSeg : lastSeg)[0];
        const pts: Point[] = isSpan
          ? (() => {
              const s: Point = { offset: firstSeg[1], path: firstSeg[0] };
              const e: Point = { offset: lastSeg[2], path: lastSeg[0] };
              return comparePoints(s, e) === 0
                ? [s]
                : reverse
                  ? [e, s]
                  : [s, e];
            })()
          : wordPositions(rSegs.map((s) => s[3]).join(''), reverse).map(
              (logical): Point => {
                let consumed = 0;
                for (let i = 0; i < rSegs.length; i += 1) {
                  const [path, start, endOff, text] = rSegs[i];
                  const end = consumed + text.length;
                  if (logical < end) {
                    return { offset: start + logical - consumed, path };
                  }
                  if (logical === end) {
                    return i === rSegs.length - 1 || !reverse
                      ? { offset: endOff, path }
                      : { offset: rSegs[i + 1][1], path: rSegs[i + 1][0] };
                  }
                  consumed = end;
                }
                return { offset: lastSeg[2], path: lastSeg[0] };
              }
            );
        for (const pt of pts) {
          if (!d) {
            d = 1;
            if (!comparePoints(pt, originPt)) continue;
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
      const cells = selectedCells(view.selection, read.node);
      if (cells) {
        let shared: Record<string, unknown> | undefined;
        for (const at of cells.paths) {
          for (const [leaf] of nodesIter({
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
      return readTextMarks(rt, read, isSelectionInScope, (sel) => {
        const [start, end] = orderRangePoints(sel.anchor, sel.focus);
        return (
          findFirstRangeLeaf(
            nodesIter({ at: sel, root: sel.root }),
            start,
            end
          ) ?? read.node(start.path, sel.root)
        );
      });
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
    ranges: { get: resolveRange },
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
        const raw: readonly Descendant[] = Array.isArray(input)
          ? input
          : isObj(input) && Array.isArray(input.content)
            ? (input.content as readonly Descendant[])
            : [];
        return fitNodesToParent(
          getSchema(),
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
  readonly insertTo?: Path;
  readonly moves: ReadonlyArray<{ readonly from: Path; readonly to: Path }>;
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

export interface SideTransferContext {
  readonly blockedRootMove: (parent: Path) => boolean;
  readonly fromRoot: string | undefined;
  readonly runVetoes: (
    edge: 'after' | 'before',
    side: 'end' | 'start'
  ) => boolean;
  readonly sameRoot: boolean;
  readonly side: 'end' | 'start';
  readonly sourceEntries: ReadonlyArray<readonly [ElementNode, Path]>;
  readonly sourceNodes: readonly ElementNode[];
  readonly targetEntry: readonly [ElementNode, Path];
  readonly targetRoot: string | undefined;
}

export function evaluateSideTransfer<T>(
  editor: ReturnType<EditorSurfaceRuntime['getEditor']>,
  rawInput: unknown,
  execute: boolean,
  onSide: (ctx: SideTransferContext) => T
): T | { readonly admitted: false; readonly reason: string } {
  const rt = SURFACE_RUNTIMES.get(editor.read);
  return rt
    ? (evaluateTransferPlan(
        rt,
        editor.read,
        rawInput,
        'move',
        execute,
        onSide
      ) as unknown as T | { readonly admitted: false; readonly reason: string })
    : { admitted: false, reason: 'policy' };
}

export function evaluateTransferPlan(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  rawInput: unknown,
  defaultIntent: 'copy' | 'move' = 'move',
  execute = false,
  onSide?: (ctx: SideTransferContext) => unknown
): TransferPlanResult {
  if (rt.isDestroyed()) return fail('destroyed');
  if (rt.isWriteBlocked()) return fail('read-only-target');
  const editor = rt.getEditor();
  const input = asObject(rawInput) ?? {};
  const intent: 'copy' | 'move' =
    !execute && input.intent === 'copy' ? 'copy' : defaultIntent;
  const explicitRoot = normRoot(input.root);
  const scoped = normRoot(rt.scopedRoot);
  let targetRoot =
    explicitRoot ?? normRoot(explicitRootOf(read.selection())) ?? scoped;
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
    eds: ReadonlyArray<typeof editor>,
    ctx: Record<string, unknown>
  ) =>
    eds.some((ed) =>
      collectContributions(ed, 'transfer.veto').some((v) => v(ctx, editor))
    );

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
      return fail('policy');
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
      return fail('source-missing');
    }
    const end =
      !last.offset && pathCompare(start.path, last.path)
        ? (srcRead.points.before(last, { root: fromRoot }) ?? last)
        : last;
    const range = { anchor: start, focus: end, root: fromRoot };
    const value = srcRead.text.string({ kind: 'text', ...range }, fromRoot);
    if (!value) return fail('source-missing');
    const to = asObject(input.to) as
      | { edge?: string; key?: NodeKey; point?: Point }
      | undefined;
    let point = to?.point;
    if (!point && to?.key) {
      const target = findElementEntry(rt, read, to.key, targetRoot);
      if (target) {
        targetRoot = target[2];
        point = read.points[to.edge === 'before' ? 'start' : 'end'](
          target[1],
          targetRoot
        );
      }
    }
    if (!isPointLike(point)) return fail('target-missing');
    targetRoot = normRoot(point.root ?? targetRoot);
    if (!valid(point, targetRoot)) return fail('target-missing');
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
      return fail('policy');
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

  const byPath = new Map<string, readonly [ElementNode, Path]>();
  if (Array.isArray(input.nodes)) {
    for (const key of input.nodes) {
      const found = findElementEntry(rt, read, key, targetRoot);
      if (!found) return fail('source-missing');
      targetRoot ??= found[2];
      byPath.set(found[1].join(','), [found[0], found[1]]);
    }
  } else {
    for (const key of read.transfer.nodes(optRoot(targetRoot))) {
      const found = read.nodes.get(key, targetRoot);
      if (found && isElementNode(found[0])) {
        byPath.set(found[1].join(','), [found[0], found[1]]);
      }
    }
  }
  if (!byPath.size) return fail('source-missing');

  const sourceEntries = dedupeNodeSelectionPaths(
    [...byPath.values()].map(([, p]) => p)
  ).flatMap((p) => {
    const entry = byPath.get(p.join(','));
    return entry ? [entry] : [];
  });
  const fromRoot = targetRoot;
  const { schema } = editor.kit;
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
    insertTo?: Path
  ): TransferMovePlan => ({
    admitted: true,
    fromRoot,
    ...(insertTo && { insertTo }),
    moves,
    sourceEntries,
    targetEdge: { edge, key: read.key(node, targetRoot), path },
    targetRoot,
  });

  const { to } = input;
  if (to === undefined) {
    return runVetoes('after', sourceEntries[0])
      ? fail('policy')
      : { admitted: true, fromRoot, moves: [], sourceEntries, targetRoot };
  }

  let targetEntry: readonly [ElementNode, Path] | null = null;
  let edge: 'after' | 'before' | 'inside' = 'after';
  let side: 'end' | 'start' | undefined;
  const isStep = to === 'next' || to === 'previous';
  if (isStep) {
    const [parentPath, firstIdx] = parentAndIndex(sourceEntries[0][1]);
    const lastIdx = sourceEntries.at(-1)?.[1].at(-1) ?? 0;
    if (
      lastIdx - firstIdx + 1 !== sourceEntries.length ||
      blockedRootMove(parentPath) ||
      sourceEntries.some(
        ([, p]) =>
          p.length !== parentPath.length + 1 ||
          pathCompare(p.slice(0, -1), parentPath)
      )
    ) {
      return fail('policy');
    }
    const siblings = read.nodes.children(parentPath, targetRoot);
    const isPrev = to === 'previous';
    edge = isPrev ? 'before' : 'after';
    if (isPrev ? firstIdx <= 0 : lastIdx >= siblings.length - 1) {
      return fail(runVetoes(edge, sourceEntries[0]) ? 'policy' : 'no-op');
    }
    const targetIdx = (isPrev ? firstIdx : lastIdx) + (isPrev ? -1 : 1);
    const sibling = siblings[targetIdx];
    if (!isElementNode(sibling)) return fail('target-missing');
    targetEntry = [sibling, [...parentPath, targetIdx]];
  } else {
    if (!isObj(to)) return fail('target-missing');
    const toRec = to as {
      edge?: 'after' | 'before' | 'inside';
      key?: NodeKey;
      path?: Path;
      side?: 'end' | 'start';
    };
    if (toRec.side !== undefined && !onSide) return fail('policy');
    if (source) targetRoot = explicitRoot ?? scoped;
    if (Array.isArray(toRec.path)) {
      const n = read.node(toRec.path, targetRoot);
      if (isElementNode(n)) targetEntry = [n, toRec.path];
    } else if (toRec.key !== undefined) {
      const found = findElementEntry(rt, read, toRec.key, targetRoot);
      if (found) {
        targetEntry = [found[0], found[1]];
        targetRoot = found[2];
      }
    }
    if (!targetEntry) return fail('target-missing');
    ({ side } = toRec);
    edge =
      toRec.edge === 'before' || toRec.edge === 'inside' ? toRec.edge : 'after';
  }

  const [targetNode, targetPath] = targetEntry;
  const sameRoot = fromRoot === targetRoot;
  if (
    !isStep &&
    intent === 'move' &&
    sameRoot &&
    sourceEntries.some(([, p]) => pathStartsWith(targetPath, p))
  ) {
    return fail('inside-source');
  }
  const resolvedTarget = targetEntry;
  if (side !== undefined) {
    return onSide
      ? (onSide({
          blockedRootMove,
          fromRoot,
          runVetoes: (e, s) => runVetoes(e, resolvedTarget, s),
          sameRoot,
          side,
          sourceEntries,
          sourceNodes,
          targetEntry: resolvedTarget,
          targetRoot,
        }) as TransferPlanResult)
      : fail('policy');
  }
  const destParent = edge === 'inside' ? targetPath : targetPath.slice(0, -1);
  if (blockedRootMove(destParent) || runVetoes(edge, targetEntry)) {
    return fail('policy');
  }
  const insertIdx =
    edge === 'inside'
      ? targetNode.children.length
      : (targetPath.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);
  const insertTo: Path = [...destParent, insertIdx];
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
    return admit(edge, targetNode, targetPath, [], insertTo);
  }
  if (!sameRoot) {
    return admit(
      edge,
      targetNode,
      targetPath,
      sourceEntries
        .slice()
        .reverse()
        .map(([, from]) => ({ from, to: insertTo })),
      insertTo
    );
  }
  const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
  const cur: Path[] = sourceEntries.map(([, p]) => p.slice());
  const landing = destParent.slice();
  let nextInsert = insertIdx;
  for (let i = 0; i < cur.length; i += 1) {
    const from = cur[i];
    const [parent, fromIndex] = parentAndIndex(from);
    if (!pathCompare(parent, landing) && fromIndex < nextInsert) {
      nextInsert -= 1;
    }
    if (pathStartsWith(landing, parent) && landing[parent.length] > fromIndex) {
      landing[parent.length] -= 1;
    }
    const toPath = [...landing, nextInsert];
    nextInsert += 1;
    if (!pathCompare(from, toPath)) continue;
    moves.push({ from, to: toPath });
    for (let j = i + 1; j < cur.length; j += 1) {
      cur[j] =
        mapPath(cur[j], { from, kind: 'moveNode', to: toPath }) ?? cur[j];
    }
  }
  return moves.length
    ? admit(edge, targetNode, targetPath, moves, insertTo)
    : fail('no-op');
}
