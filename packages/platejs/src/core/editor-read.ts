import { comparePoints, pathCompare, pathStartsWith, sameValue } from './clone';
import {
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  READ_NODE_LOOKUPS,
  SURFACE_RUNTIMES,
} from './commit-pipeline';
import { getEditorHistoryCoordinator } from './editor';
import type {
  EditorRead,
  ReadNodesHelper,
  ReadSelectionHelper,
} from './editor-types';
import { createKernelRead, readMiddleware } from './kernel-read';
import { createNodeLookup } from './node-index';
import { asObject, getOrInit, isFunction, isObj } from './plugin-utils';
import { countWork } from './ports';
import {
  nodesAbove,
  nodesBlock,
  nodesBlocks,
  nodesById,
  nodesByType,
  nodesChildren,
  nodesEntries,
  nodesFind,
  nodesFirst,
  nodesGet,
  nodesIsContent,
  nodesIsEmpty,
  nodesIsInline,
  nodesIsVoid,
  nodesLast,
  nodesLeaf,
  nodesParent,
  nodesPath,
  nodesSome,
  nodesToArray,
} from './queries/nodes';
import {
  pointsAfter,
  pointsBefore,
  pointsEnd,
  pointsStart,
} from './queries/points';
import { rangesGet } from './queries/ranges';
import { rootsGet } from './queries/roots';
import { schemaCanPlace } from './queries/schema';
import {
  marksGet,
  selectionContains,
  selectionGridCells,
  selectionIntersects,
  selectionIsAcrossBlocks,
  selectionIsAtBlockEnd,
  selectionIsCollapsed,
  selectionIsExpanded,
  selectionIsValid,
  selectionNodeEntries,
  selectionNodeMode,
  selectionRange,
  selectionRanges,
} from './queries/selection';
import { fragmentGet, sliceExport, sliceFitContent } from './queries/slice';
import { textString } from './queries/text';
import { explicitRootOf } from './selection-root';
import { mapPath, normalizeMappedRoot as normRoot } from './step-mapping';
import type { ContentSlice } from './tree-api';
import { isPointLike, isRangeLike, orderRangePoints } from './tx-delete';
import { isSetRootInDoc } from './tx-operations';
import { dedupeNodeSelectionPaths, optRoot, parentAndIndex } from './tx-utils';
import type {
  ElementNode,
  HistoryReadSnapshot,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
} from './types';
import { isElementNode, isTextNode } from './types';

type PointWithRoot = Point & { readonly root?: string };
type RangeLike = {
  readonly anchor: PointWithRoot;
  readonly focus: PointWithRoot;
  readonly root?: string;
};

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

type IndexCacheEntry = readonly [number, number, ReadView | undefined, unknown];
type IndexArgCache = readonly [
  WeakMap<object, IndexCacheEntry>,
  Map<unknown, IndexCacheEntry>,
];

function initSurfaceRead(rt: EditorSurfaceRuntime, selectionRoot?: string) {
  const read = createKernelRead(rt, selectionRoot);
  SURFACE_RUNTIMES.set(read, rt);
  const lookup = createNodeLookup(rt, read);
  READ_NODE_LOOKUPS.set(read, lookup.findByKeyOrRefWithRoot);
  return { lookup, read };
}

export function createMountedRead(
  rt: EditorSurfaceRuntime,
  selectionRoot = rt.scopedRoot
): EditorRead {
  const { read } = initSurfaceRead(rt, selectionRoot);
  return Object.assign(read, {
    nodes: {
      get: (at?: any, opts?: any) => nodesGet(rt.getEditor(), at, opts),
      path: (at: any, root?: string) => nodesPath(rt.getEditor(), at, root),
    },
  });
}

export function createEditorRead(
  rt: EditorSurfaceRuntime,
  selectionRoot = rt.scopedRoot
): EditorRead {
  const { scopedRoot } = rt;
  const { lookup, read } = initSurfaceRead(rt, selectionRoot);
  const withReadMw = readMiddleware(rt);
  const { ensurePropMap, findByKeyOrRefWithRoot, getRootNodeLookupIndex } =
    lookup;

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
      canPlace: (nodes: unknown, options?: Record<string, unknown>) =>
        schemaCanPlace(rt.getEditor(), nodes, options),
    });
  };

  const ed = () => rt.getEditor();
  const bind =
    <F extends (r: any, ...a: any[]) => any>(fn: F) =>
    (...a: any[]) =>
      fn(ed(), ...a);
  const bindAll = <T extends Record<string, (r: any, ...a: any[]) => any>>(
    fns: T
  ) =>
    Object.fromEntries(
      Object.entries(fns).map(([k, fn]) => [k, bind(fn)])
    ) as any;
  const nodesIter = bind(nodesEntries);
  const fragment = bind(fragmentGet);
  const getSel = read.selection;

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    ...bindAll({
      above: nodesAbove,
      block: nodesBlock,
      blocks: nodesBlocks,
      byId: nodesById,
      byType: nodesByType,
      children: nodesChildren,
      find: nodesFind,
      first: nodesFirst,
      get: nodesGet,
      isContent: nodesIsContent,
      isEmpty: nodesIsEmpty,
      isInline: nodesIsInline,
      isVoid: nodesIsVoid,
      last: nodesLast,
      leaf: nodesLeaf,
      parent: nodesParent,
      path: nodesPath,
      some: nodesSome,
      string: textString,
      toArray: nodesToArray,
    }),
    elementReadOnly: () => false,
    entries: nodesIter as ReadNodesHelper['entries'],
    fragment,
    levels: nodesIter,
    next: noopUndef,
    previous: noopUndef,
  });

  const readSelectionHelper: ReadSelectionHelper = Object.assign(getSel, {
    ...bindAll({
      contains: selectionContains,
      grid: selectionGridCells,
      intersects: selectionIntersects,
      isAcrossBlocks: selectionIsAcrossBlocks,
      isAtBlockEnd: selectionIsAtBlockEnd,
      isCollapsed: selectionIsCollapsed,
      isExpanded: selectionIsExpanded,
      isValid: selectionIsValid,
      nodeMode: selectionNodeMode,
      nodes: selectionNodeEntries,
      range: selectionRange,
      ranges: selectionRanges,
    }),
    value: getSel,
  });

  const histQueries = historyQueryMethods(rt);

  Object.assign(read, {
    fragment,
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
    marks: bind(marksGet),
    nodes: readNodesHelper,
    points: bindAll({
      after: pointsAfter,
      before: pointsBefore,
      end: pointsEnd,
      start: pointsStart,
    }),
    ranges: { get: bind(rangesGet) },
    roots: bind(rootsGet),
    selection: readSelectionHelper,
    slice: {
      export: ({ at }: { at?: Selection } = {}): ContentSlice => {
        const selection =
          at && !at.kind ? { ...at, kind: 'text' as const } : (at ?? getSel());
        return withReadMw('slice.export', { selection }, () =>
          sliceExport(ed(), selection ? { at: selection } : undefined)
        );
      },
      fitContent: bind(sliceFitContent),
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

  const findEl = (k: unknown) => findElementEntry(rt, read, k, targetRoot);
  const nodeAt = (p: Path) => read.node(p, targetRoot);
  const keyAt = (x: ElementNode | Path) => read.key(x, targetRoot);

  const byPath = new Map<string, readonly [ElementNode, Path]>();
  if (Array.isArray(input.nodes)) {
    for (const key of input.nodes) {
      const found = findEl(key);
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
    const p = nodeAt(path);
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
    p.length > 1 ? keyAt(p.slice(0, -1)) : null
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
    targetEdge: { edge, key: keyAt(node), path },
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
      const n = nodeAt(toRec.path);
      if (isElementNode(n)) targetEntry = [n, toRec.path];
    } else if (toRec.key !== undefined) {
      const found = findEl(toRec.key);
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
    const parent = nodeAt(destParent);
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
