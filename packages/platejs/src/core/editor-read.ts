import {
  chunkedGet,
  getDocMainChunks,
  getRootChunks,
  snapshotDocument,
} from './chunk-list';
import {
  cloneValue,
  getNodeAt,
  isSafeObjectKey,
  pathCompare,
  pathStartsWith,
  sameValue,
} from './clone';
import {
  DESTROYED_DOC_VALUE,
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
  findElement,
  findRootOwner,
  getDocRootNodes,
} from './commit-pipeline';
import { getEditorHistoryCoordinator } from './editor';
import type {
  EditorRead,
  EditorReadView,
  ReadNodesHelper,
  ReadNodesOptions,
  ReadSelectionHelper,
} from './editor-types';
import {
  collectBlocks,
  collectNodeText,
  rangeText,
  extractFilterNodeTypes,
  findAncestor,
  queryBounds,
} from './node-query';
import { readPersistedStateField } from './persistence';
import {
  isNumber,
  isString,
  isFunction,
  asObject,
  isObj,
  getOrInit,
} from './plugin-utils';
import { countWork } from './ports';
import { extractSlice } from './schema';
import {
  gridPaths,
  rectanglePaths,
  selectedCells,
  validPaths,
} from './selected-cells';
import {
  explicitRootOf,
  resolveSelectionRoot,
  trySelectionRoot,
} from './selection-root';
import { mapPath } from './step-mapping';
import { getNodeAtDoc } from './steps';
import type { ContentSlice } from './tree-api';
import {
  commonPathLength,
  findInListDir,
  isPointLike,
  orderRangePoints,
} from './tx-delete';
import type {
  Descendant,
  DocumentValue,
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

function comparePoints(a: Point, b: Point): -1 | 0 | 1 {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0
    ? cmp
    : a.offset < b.offset
      ? -1
      : a.offset > b.offset
        ? 1
        : 0;
}

type PointWithRoot = Point & { readonly root?: string };
type RangeLike = {
  readonly anchor: PointWithRoot;
  readonly focus: PointWithRoot;
  readonly root?: string;
};

interface PointStepOptions {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'block' | 'character' | 'line' | 'offset' | 'word';
  readonly voids?: boolean;
}

const isRangeLike = (value: unknown): value is RangeLike =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    isPointLike((value as { readonly anchor?: unknown }).anchor) &&
    isPointLike((value as { readonly focus?: unknown }).focus)
  );

function locationRoot(target: unknown) {
  if (isPointLike(target)) return target.root;
  if (isRangeLike(target)) return target.root ?? trySelectionRoot(target);
  return undefined;
}

// Word movement treats CJK scalars separately and adjacent emoji as one unit.
// Keep explicit ranges so boundaries do not depend on the host's Unicode version.
const cjk = String.raw`[\u2E80-\u2FFF\u3007\u3040-\u312F\u31A0-\u31BF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\u{20000}-\u{2A6DF}\u{2A700}-\u{2EE5F}\u{2F800}-\u{2FA1F}\u{30000}-\u{3347F}]`;
const combining = String.raw`[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\u302A-\u302F\u3099-\u309A\uFE00-\uFE0F\uFE20-\uFE2F\u{16FE4}\u{16FF0}-\u{16FF1}\u{E0100}-\u{E01EF}]`;
const emojiBase = String.raw`[\u00A9\u00AE\u203C\u2049\u2122\u2139\u2194-\u21FF\u2300-\u23FF\u2500-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]`;
const emojiMark = String.raw`[\u20E3\uFE00-\uFE0F\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]`;
const keycap = String.raw`[#*0-9]\uFE0F?\u20E3`;
const separator = String.raw`[\u0000-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u00BF\u00D7\u00F7\u2000-\u20CF\u2100-\u23FF\u2500-\u2BFF\u2E00-\u2E7F\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\uFFF0-\uFFFF]`;

const core = `(?!${cjk}|${emojiBase}|${separator}).`;
const word = `${core}(?:${combining}|['\u2019]?${core})*`;
const emoji = `${emojiBase}(?:${emojiMark}|\\u200d${emojiBase})*`;
const wordUnits = new RegExp(
  `(?:${keycap}|${emoji})+|${cjk}${combining}*|${word}`,
  'gu'
);

function wordPositions(text: string, reverse: boolean) {
  const positions: number[] = reverse ? [] : [0];
  for (const match of text.matchAll(wordUnits)) {
    positions.push(reverse ? match.index : match.index + match[0].length);
  }
  // Separators travel with the following unit in the direction of movement.
  if (reverse) {
    positions.push(text.length);
    positions.reverse();
  }
  const end = reverse ? 0 : text.length;
  if (positions.at(-1) !== end) positions.push(end);
  return positions;
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && isFunction(Intl.Segmenter)
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

const stepCharacterOffset = (
  text: string,
  offset: number,
  reverse: boolean
): number => {
  if (reverse) {
    if (offset <= 0) return 0;
    if (GRAPHEME_SEGMENTER) {
      let prev = 0;
      for (const seg of GRAPHEME_SEGMENTER.segment(text.slice(0, offset))) {
        if (seg.index < offset) prev = seg.index;
      }
      return prev;
    }
    const low = text.charCodeAt(offset - 1);
    const high = offset >= 2 ? text.charCodeAt(offset - 2) : 0;
    return low >= 0xdc_00 &&
      low <= 0xdf_ff &&
      high >= 0xd8_00 &&
      high <= 0xdb_ff
      ? offset - 2
      : offset - 1;
  }
  if (offset >= text.length) return text.length;
  if (GRAPHEME_SEGMENTER) {
    const iter = GRAPHEME_SEGMENTER.segment(text.slice(offset))[
      Symbol.iterator
    ]();
    const first = iter.next();
    if (!first.done) {
      return Math.min(text.length, offset + first.value.segment.length);
    }
  }
  const cp = text.codePointAt(offset);
  return Math.min(
    text.length,
    offset + (cp !== undefined && cp > 0xff_ff ? 2 : 1)
  );
};

export function getOrderedSelectionEndpointsFromView(view: ReadView): {
  readonly end: Point;
  readonly root?: string;
  readonly start: Point;
} | null {
  const sel = view.selection;
  if (!sel || sel.kind !== 'text') return null;
  const anchorFirst = comparePoints(sel.anchor, sel.focus) <= 0;
  return {
    end: anchorFirst ? sel.focus : sel.anchor,
    root: sel.root,
    start: anchorFirst ? sel.anchor : sel.focus,
  };
}

function searchRoots<T>(
  rt: EditorSurfaceRuntime,
  lookup: (root: string) => T | null
): T | null {
  const { roots } = rt.getProjectedRead();
  for (const root of Object.keys(roots)) {
    if (!Object.hasOwn(roots, root)) continue;
    const hit = lookup(root);
    if (hit !== null) return hit;
  }
  return null;
}

const noopUndef = () => undefined;
const getOwn = <T>(
  o: Readonly<Record<string, T>> | undefined,
  k: string
): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

const hasAuthoredDeleteMark = (node: Descendant): boolean => {
  const raw = (node as Record<string, unknown>).authored;
  if (!raw) return false;
  const entries = Array.isArray(raw) ? raw : [raw];
  for (const item of entries) {
    if (
      item &&
      typeof item === 'object' &&
      (item as Record<string, unknown>).kind === 'delete'
    ) {
      return true;
    }
  }
  return false;
};

interface IndexCacheEntry {
  readonly projectedView: ReadView | undefined;
  readonly readEpoch: number;
  readonly value: unknown;
  readonly version: number;
}

interface IndexArgCache {
  readonly objects: WeakMap<object, IndexCacheEntry>;
  readonly primitives: Map<unknown, IndexCacheEntry>;
}

export function createEditorRead(
  rt: EditorSurfaceRuntime,
  selectionRoot = rt.scopedRoot
): EditorRead {
  const { scopedRoot } = rt;
  const indexCache = new WeakMap<object, Map<object, IndexArgCache>>();
  let cachedRawSchema: ReturnType<typeof rt.getEditor>['kit']['schema'] | null =
    null;
  let cachedBoundSchema:
    | ReturnType<typeof rt.getEditor>['kit']['schema']
    | null = null;
  const getSchema = () => {
    const raw = rt.getEditor().kit.schema;
    if (cachedRawSchema === raw && cachedBoundSchema) {
      return cachedBoundSchema;
    }
    cachedRawSchema = raw;
    cachedBoundSchema = {
      ...raw,
      canPlace: (
        nodes: unknown,
        options?: Record<string, unknown>
      ): boolean => {
        if (
          options &&
          options.parentType === undefined &&
          options.parent === undefined &&
          Array.isArray(options.at) &&
          options.at.length >= 2 &&
          options.at.every((n) => isNumber(n))
        ) {
          const parentPath = (options.at as Path).slice(0, -1);
          const sel = read.selection();
          const rawRoot = isString(options.root)
            ? options.root
            : (scopedRoot ?? (sel ? sel.root : undefined));
          const targetRoot = rawRoot === 'main' ? undefined : rawRoot;
          const parentNode = read.node(parentPath, targetRoot);
          if (parentNode && isElementNode(parentNode)) {
            return raw.canPlace(nodes, {
              ...options,
              parent: parentNode,
              parentType: parentNode.type,
            });
          }
        }
        return raw.canPlace(nodes, options);
      },
    };
    return cachedBoundSchema;
  };
  const withReadMw = <A, R>(
    name: string,
    arg: A,
    base: (resolved: any) => R
  ): R =>
    rt.hasReadMiddleware(name)
      ? rt.runWithReadMiddleware(name, arg, base)
      : base(arg);

  const collectNodes = (
    opts?: ReadNodesOptions
  ): Array<readonly [Descendant, Path]> => {
    const targetTypes = extractFilterNodeTypes(opts?.type);
    const rawAt = opts?.at;
    let scopePath: Path | null = null;
    let rangeStart: Path | null = null;
    let rangeEnd: Path | null = null;
    let effectiveRoot = opts?.root;
    if (Array.isArray(rawAt)) {
      scopePath = rawAt.length > 0 ? (rawAt as Path) : null;
    } else if (rawAt && typeof rawAt === 'object') {
      if (effectiveRoot === undefined) effectiveRoot = explicitRootOf(rawAt);
      const bounds = queryBounds(rawAt);
      if (bounds) [rangeStart, rangeEnd] = bounds;
    }
    const entries: Array<readonly [Descendant, Path]> = [];
    const visit = (item: Descendant, p: Path, checkRange: boolean) => {
      countWork('walkedSlots');
      if (checkRange) countWork('tokenRangeVisits');
      if (
        checkRange &&
        rangeStart !== null &&
        rangeEnd !== null &&
        !pathStartsWith(rangeStart, p) &&
        !pathStartsWith(rangeEnd, p) &&
        !pathStartsWith(p, rangeEnd) &&
        (pathCompare(rangeStart, p) > 0 || pathCompare(p, rangeEnd) > 0)
      ) {
        return;
      }
      const matchesType =
        !targetTypes || (isElementNode(item) && targetTypes.has(item.type));
      if (matchesType && (!opts?.match || opts.match(item, p))) {
        entries.push([item, p]);
      }
      if (isElementNode(item)) {
        for (let i = 0; i < item.children.length; i += 1) {
          visit(item.children[i], [...p, i], checkRange);
        }
      }
    };
    if (scopePath !== null) {
      const target = read.node(scopePath, effectiveRoot);
      if (target) visit(target, [...scopePath], false);
    } else {
      const total = read.blockCount(effectiveRoot);
      const from = rangeStart?.length ? Math.max(0, rangeStart[0]) : 0;
      const to = rangeEnd?.length
        ? Math.min(total - 1, rangeEnd[0])
        : total - 1;
      const ranged = rangeStart !== null && rangeEnd !== null;
      for (let i = from; i <= to; i += 1) {
        const blk = read.blockAt(i, effectiveRoot);
        if (blk) visit(blk, [i], ranged);
      }
    }
    if (opts?.reverse) entries.reverse();
    return entries;
  };

  const nodesIter = function* (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    yield* collectNodes(opts);
  };

  interface RootNodeLookupIndex {
    byId: Map<string, readonly [Descendant, Path]> | null;
    byKey: Map<string, readonly [Descendant, Path]> | null;
    byProp: Map<string, Map<unknown, readonly [ElementNode, Path]>> | null;
    byRef: WeakMap<Descendant, Path> | null;
    kids: readonly Descendant[];
    readonly session: object;
    valueRef: object;
  }
  let cachedIndexValueRef: object | null = null;
  let cachedIndexDoc: DocumentValue | null = null;
  let cachedIndexSession: object | null = null;
  const rootNodeLookupCache = new Map<string, RootNodeLookupIndex>();

  const tryPatchLookupCacheForNonStructuralCommit = (
    session: ReturnType<typeof rt.getSession>,
    valueRef: object
  ): boolean => {
    if (
      rootNodeLookupCache.size === 0 ||
      cachedIndexSession !== session ||
      cachedIndexDoc === null ||
      rt.isProjected()
    ) {
      return false;
    }
    const lastCommit = rt.getLastCommit();
    if (
      !lastCommit ||
      lastCommit.before !== cachedIndexDoc ||
      lastCommit.after !== session.valueRef
    ) {
      return false;
    }
    const pathSteps: Array<{ readonly path: Path; readonly root?: string }> =
      [];
    for (const step of lastCommit.steps) {
      switch (step.kind) {
        case 'recordOp':
        case 'setMeta':
        case 'setSelection': {
          break;
        }
        case 'setLeafMarks':
        case 'spliceText': {
          pathSteps.push({ path: step.path, root: step.root });
          break;
        }
        case 'setProps': {
          if (
            Object.hasOwn(step.prev, 'id') ||
            Object.hasOwn(step.next, 'id')
          ) {
            return false;
          }
          pathSteps.push({ path: step.path, root: step.root });
          break;
        }
        default: {
          return false;
        }
      }
    }

    const beforeDoc = lastCommit.before;
    const afterDoc = lastCommit.after;
    for (const { path, root: stepRoot } of pathSteps) {
      const rKey = stepRoot ?? '';
      const entry = rootNodeLookupCache.get(rKey);
      if (!entry) continue;
      let oldList = getDocRootNodes(beforeDoc, stepRoot);
      const afterRootKids = getDocRootNodes(afterDoc, stepRoot);
      let newList = afterRootKids;
      for (let d = 0; d < path.length; d += 1) {
        const idx = path[d];
        const oldNode = oldList[idx];
        const newNode = newList[idx];
        if (!oldNode || !newNode) return false;
        if (oldNode !== newNode) {
          const p = path.slice(0, d + 1);
          if (entry.byRef !== null) {
            entry.byRef.delete(oldNode);
            entry.byRef.set(newNode, p);
          }
          if (entry.byKey !== null) {
            const k = String(session.getNodeKey(newNode));
            const cur = entry.byKey.get(k);
            if (!cur || cur[0] === oldNode) {
              entry.byKey.set(k, [newNode, p]);
            }
          }
          if (
            entry.byId !== null &&
            isElementNode(newNode) &&
            isString(newNode.id) &&
            newNode.id.length > 0
          ) {
            const cur = entry.byId.get(newNode.id);
            if (cur && cur[0] === oldNode) {
              entry.byId.set(newNode.id, [newNode, p]);
            }
          }
        }
        if (d + 1 < path.length) {
          if (!isElementNode(oldNode) || !isElementNode(newNode)) return false;
          oldList = oldNode.children;
          newList = newNode.children;
        }
      }
      entry.kids = afterRootKids;
    }

    for (const entry of rootNodeLookupCache.values()) {
      entry.valueRef = valueRef;
    }
    cachedIndexValueRef = valueRef;
    cachedIndexDoc = afterDoc;
    return true;
  };

  const getRootNodeLookupIndex = (
    rootName: string | undefined,
    session: ReturnType<typeof rt.getSession>
  ): RootNodeLookupIndex => {
    const { valueRef } = session;
    if (
      cachedIndexValueRef !== valueRef &&
      !tryPatchLookupCacheForNonStructuralCommit(session, valueRef)
    ) {
      rootNodeLookupCache.clear();
      cachedIndexValueRef = valueRef;
      cachedIndexDoc = rt.isProjected() ? null : session.valueRef;
      cachedIndexSession = session;
    }
    const effectiveRoot = rootName ?? scopedRoot;
    const rootKey =
      effectiveRoot === undefined || effectiveRoot === 'main'
        ? 'main'
        : effectiveRoot;
    const kids = read.children(rootName);
    const cached = rootNodeLookupCache.get(rootKey);
    if (
      cached &&
      cached.valueRef === valueRef &&
      cached.kids === kids &&
      cached.session === session
    ) {
      return cached;
    }
    const fresh: RootNodeLookupIndex = {
      byId: null,
      byKey: null,
      byProp: null,
      byRef: null,
      kids,
      session,
      valueRef,
    };
    rootNodeLookupCache.set(rootKey, fresh);
    return fresh;
  };

  const ensurePropMap = (
    index: RootNodeLookupIndex,
    property: string
  ): Map<unknown, readonly [ElementNode, Path]> => {
    let { byProp } = index;
    if (byProp === null) {
      byProp = new Map();
      index.byProp = byProp;
    }
    let propMap = byProp.get(property);
    if (propMap !== undefined) return propMap;
    propMap = new Map();
    const walk = (nodes: readonly Descendant[], prefix: Path, offset = 0) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const item = nodes[i];
        if (!isElementNode(item)) continue;
        const p = [...prefix, offset + i];
        if (Object.hasOwn(item, property)) {
          const val = (item as Readonly<Record<string, unknown>>)[property];
          if (val !== undefined && !propMap.has(val)) {
            propMap.set(val, [item, p]);
          }
        }
        if (
          item.children.length > 0 &&
          !(item.children.length === 1 && !isElementNode(item.children[0]))
        ) {
          walk(item.children, p);
        }
      }
    };
    countWork('snapshot.index');
    countWork('read.nodes', index.kids.length);
    const doc = rt.getSession().valueRef;
    const pages =
      index.kids === doc.children
        ? getDocMainChunks(doc)
        : getRootChunks(index.kids);
    countWork('identity.pageExamined', pages.chunks.length);
    for (const [page, nodes] of pages.chunks.entries()) {
      walk(nodes, [], pages.offsets[page]);
    }
    byProp.set(property, propMap);
    return propMap;
  };

  const findByKeyOrRefWithRoot = (
    at: unknown,
    root?: string,
    idOnly = false
  ):
    | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
    | undefined => {
    const byKey = isNumber(at) || isString(at);
    if (
      !byKey &&
      (!at || typeof at !== 'object' || !('text' in at || 'children' in at))
    ) {
      return undefined;
    }
    const session = rt.getSession();
    const keyStr = byKey ? String(at) : '';
    const indexNodes = (
      index: RootNodeLookupIndex,
      visit: (node: Descendant, path: Path) => void
    ) => {
      const walk = (nodes: readonly Descendant[], prefix: Path) => {
        for (let i = 0; i < nodes.length; i++) {
          const item = nodes[i];
          const path = [...prefix, i];
          visit(item, path);
          if (isElementNode(item)) walk(item.children, path);
        }
      };
      countWork('snapshot.index');
      countWork('read.nodes', index.kids.length);
      walk(index.kids, []);
    };
    const scanRoot = (
      rootName?: string,
      mode: 'id' | 'key' = 'key'
    ):
      | { readonly entry: readonly [Descendant, Path]; readonly root?: string }
      | undefined => {
      const index = getRootNodeLookupIndex(rootName, session);
      let entry: readonly [Descendant, Path] | undefined;
      if (byKey) {
        if (!index.byKey || !index.byId) {
          const keyMap = new Map<string, readonly [Descendant, Path]>();
          const idMap = new Map<string, readonly [Descendant, Path]>();
          indexNodes(index, (node, path) => {
            const key = String(session.getNodeKey(node));
            if (!keyMap.has(key)) keyMap.set(key, [node, path]);
            if (
              isElementNode(node) &&
              isString(node.id) &&
              node.id &&
              !idMap.has(node.id)
            ) {
              idMap.set(node.id, [node, path]);
            }
          });
          index.byKey = keyMap;
          index.byId = idMap;
        }
        entry = (mode === 'key' ? index.byKey : index.byId).get(keyStr);
      } else {
        if (!index.byRef) {
          const map = new WeakMap<Descendant, Path>();
          indexNodes(index, (node, path) => {
            if (!map.has(node)) map.set(node, path);
          });
          index.byRef = map;
        }
        const path = index.byRef.get(at as Descendant);
        if (path) entry = [at as Descendant, path];
      }
      return entry
        ? { entry, ...(rootName !== undefined ? { root: rootName } : {}) }
        : undefined;
    };
    let roots: ReadView['roots'] | undefined;
    let names: string[] | undefined;
    const search = (mode: 'id' | 'key') => {
      const direct = scanRoot(root, mode);
      if (direct || root !== undefined) return direct;
      roots ??= rt.getProjectedRead().roots;
      names ??= Object.keys(roots);
      for (const name of names) {
        if (!Object.hasOwn(roots, name)) continue;
        const found = scanRoot(name, mode);
        if (found) return found;
      }
      return undefined;
    };
    return (
      search(idOnly ? 'id' : 'key') ??
      (byKey && (!idOnly || root !== undefined) ? search('id') : undefined)
    );
  };

  const findByKeyOrRef = (
    at: unknown,
    root?: string
  ): readonly [Descendant, Path] | undefined =>
    findByKeyOrRefWithRoot(at, root)?.entry;

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    above: (opts?: ReadNodesOptions) => {
      const targetTypes = extractFilterNodeTypes(opts?.type);
      const sel = read.selection();
      const rawAt = opts?.at !== undefined ? opts.at : sel;
      const isKeyAt = isNumber(rawAt) || isString(rawAt);
      const resolvedKey = isKeyAt
        ? findByKeyOrRefWithRoot(rawAt, opts?.root)
        : undefined;
      const targetRoot = isKeyAt
        ? resolvedKey?.root
        : (opts?.root ?? explicitRootOf(rawAt));
      let paths: readonly Path[] = [];
      if (Array.isArray(rawAt)) {
        paths = [rawAt];
      } else if (resolvedKey) {
        paths = [resolvedKey.entry[1]];
      } else if (rawAt && typeof rawAt === 'object') {
        if ('anchor' in rawAt && 'focus' in rawAt) {
          if (
            Array.isArray(rawAt.anchor?.path) &&
            Array.isArray(rawAt.focus?.path)
          ) {
            paths = [rawAt.anchor.path, rawAt.focus.path];
          }
        } else if (
          'kind' in rawAt &&
          rawAt.kind === 'node' &&
          Array.isArray(rawAt.paths)
        ) {
          ({ paths } = rawAt);
        } else if ('path' in rawAt && Array.isArray(rawAt.path)) {
          paths = [rawAt.path];
        }
      }
      const targetPath = paths[0];
      if (!targetPath) return undefined;
      let startLen = targetPath.length;
      let allEqual = true;
      for (let i = 1; i < paths.length; i++) {
        const shared = commonPathLength(targetPath, paths[i]);
        if (shared !== targetPath.length || shared !== paths[i].length) {
          allEqual = false;
        }
        startLen = Math.min(startLen, shared);
      }
      if (allEqual) startLen -= 1;
      return findAncestor(
        read.node,
        targetPath,
        targetRoot,
        targetTypes,
        opts?.match,
        startLen
      );
    },
    block: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => {
      const sel = read.selection();
      return readNodesHelper.blocks({
        ...(opts?.at === undefined && sel !== null ? { at: sel } : {}),
        mode: opts?.mode ?? 'lowest',
        ...opts,
      })[0];
    },
    blocks: (opts?: {
      readonly type?: unknown;
      readonly coverage?: string;
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => {
      const sel = read.selection();
      const at =
        opts?.at !== undefined
          ? opts.at
          : opts?.mode !== undefined || opts?.coverage !== undefined
            ? sel
            : undefined;
      const root =
        opts?.root ??
        (at && typeof at === 'object'
          ? isString(at.root)
            ? at.root
            : trySelectionRoot(at)
          : undefined);
      return collectBlocks({
        at,
        getNode: read.node,
        getRootChildren: read.children,
        match: opts?.match,
        mode: opts?.mode,
        root,
        schema: getSchema(),
        types: extractFilterNodeTypes(opts?.type),
      });
    },
    byId: (id: string | undefined, root?: string) => {
      if (!id) return null;
      const hit = findByKeyOrRefWithRoot(id, root ?? scopedRoot, true);
      if (!hit) return null;
      const [node, path] = hit.entry;
      if (!isElementNode(node) || node.id !== id) return null;
      return {
        node,
        path,
        key: String(rt.getSession().getNodeKey(node)),
        ...(hit.root !== undefined ? { root: hit.root } : {}),
      };
    },
    byType: (
      type:
        | string
        | { readonly key: string }
        | ReadonlyArray<string | { readonly key: string }>,
      opts?: ReadNodesOptions
    ) => {
      const targetTypes = extractFilterNodeTypes(type) ?? new Set<string>();
      return readNodesHelper
        .blocks({ ...opts, match: (n) => targetTypes.has(n.type) })
        .map(([node, path]) => ({ node, path }));
    },
    children: (at?: Path | Selection | string, root?: string) => {
      if (isString(at)) return read.children(at);
      const path = Array.isArray(at) ? at : [];
      if (path.length === 0) return read.children(root);
      const parent = read.node(path, root);
      return parent && isElementNode(parent) ? parent.children : [];
    },
    elementReadOnly: () => false,
    entries: nodesIter as ReadNodesHelper['entries'],
    find: (options?: ReadNodesOptions) => {
      const sel = options?.at === undefined ? read.selection() : null;
      const effectiveOpts =
        options?.at === undefined &&
        sel?.kind === 'text' &&
        (options?.root === undefined ||
          normalizeTransferRoot(options.root) ===
            normalizeTransferRoot(sel.root))
          ? { ...options, at: sel }
          : options;
      const first = readNodesHelper(effectiveOpts)[Symbol.iterator]().next();
      return first.done ? undefined : first.value;
    },
    first: (at?: Path | Selection) => {
      const p = Array.isArray(at) ? at : [];
      const n = p.length === 0 ? read.children()[0] : read.node(p);
      return n ? ([n, p.length === 0 ? [0] : p] as const) : undefined;
    },
    fragment: (at?: Path | Selection) => read.fragment(at),
    get: ((
      at?: Path | Selection | NodeKey | Descendant | string,
      opts?: string | Record<string, unknown>
    ) => {
      const root = isString(opts) ? opts : explicitRootOf(opts);
      const found = Array.isArray(at)
        ? (() => {
            const node = read.node(at, root);
            return node ? ([node, at] as const) : undefined;
          })()
        : findByKeyOrRef(at, root);
      if (!found) return undefined;
      if (opts && typeof opts === 'object') {
        const targetTypes = extractFilterNodeTypes(opts.type);
        if (
          targetTypes &&
          (!isElementNode(found[0]) || !targetTypes.has(found[0].type))
        ) {
          return undefined;
        }
        if (
          isFunction(opts.match) &&
          !(opts.match as (node: Descendant, path: Path) => boolean)(
            found[0],
            found[1]
          )
        ) {
          return undefined;
        }
      }
      return found;
    }) as ReadNodesHelper['get'],
    isContent: (node: Descendant) =>
      !hasAuthoredDeleteMark(node) &&
      (!isElementNode(node) || !getSchema().isVoid(node.type)),
    isEmpty: (at?: Descendant | Path | Selection) => {
      if (!at) return read.children().length === 0;
      const node = Array.isArray(at)
        ? read.node(at)
        : 'children' in at || 'text' in at
          ? at
          : null;
      if (!node) return true;
      if (!isElementNode(node)) return node.text.length === 0;
      const schema = getSchema();
      const hasContent = (cur: Descendant): boolean => {
        if (!isElementNode(cur)) return cur.text.length > 0;
        if (schema.isVoid(cur.type)) return true;
        for (const child of cur.children) {
          if (hasContent(child)) return true;
        }
        return false;
      };
      return !hasContent(node);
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
      return n && !isElementNode(n) ? n : null;
    },
    levels: nodesIter,
    next: noopUndef,
    parent: (at: Path | Descendant | NodeKey, root?: string) => {
      const resolvedPath = Array.isArray(at)
        ? (at as Path)
        : readNodesHelper.path(at, root);
      if (!resolvedPath || resolvedPath.length <= 1) return undefined;
      const p = resolvedPath.slice(0, -1);
      const n = read.node(p, root);
      return n && isElementNode(n) ? ([n, p] as const) : undefined;
    },
    path: (at: Path | Descendant | NodeKey | string, root?: string) =>
      Array.isArray(at)
        ? (at as Path)
        : (findByKeyOrRef(at, root ?? scopedRoot)?.[1] ?? null),
    previous: noopUndef,
    some: (opts?: ReadNodesOptions) => {
      if (opts && opts.at === undefined) {
        const sel = read.selection();
        if (sel?.kind === 'text') {
          return collectNodes({ ...opts, at: sel }).length > 0;
        }
      }
      return collectNodes(opts).length > 0;
    },
    string: (at?: Path | Selection, root?: string) => {
      if (Array.isArray(at)) {
        if (at.length === 0) {
          return read
            .children(root)
            .filter(
              (n) =>
                !isElementNode(n) ||
                !n.childRoots ||
                !getSchema().isVoid(n.type)
            )
            .map(collectNodeText)
            .join('');
        }
        const n = read.node(at, root);
        return n ? collectNodeText(n) : '';
      }
      if (
        at &&
        typeof at === 'object' &&
        'anchor' in at &&
        'focus' in at &&
        at.anchor &&
        at.focus
      ) {
        const rangeRoot = root ?? explicitRootOf(at) ?? trySelectionRoot(at);
        return rangeText(at, rangeRoot, read.node, nodesIter);
      }
      return read.children(root).map(collectNodeText).join('\n');
    },
    toArray: collectNodes,
  });

  const isSelectionInScope = ({ selection }: ReadView) =>
    selectionRoot === undefined ||
    (resolveSelectionRoot(selection) ?? 'main') === selectionRoot;
  const getSel = () => {
    const view = rt.getProjectedRead();
    return isSelectionInScope(view) ? view.selection : null;
  };
  const getOrderedEndpoints = () => {
    const view = rt.getProjectedRead();
    return isSelectionInScope(view)
      ? getOrderedSelectionEndpointsFromView(view)
      : null;
  };

  const matchSelectionTarget = (
    target: Path | Point | { readonly anchor: Point; readonly focus: Point },
    intersect: boolean
  ): boolean => {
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
    if ('anchor' in target && 'focus' in target) {
      const fwd = comparePoints(target.anchor, target.focus) <= 0;
      const s = fwd ? target.anchor : target.focus;
      const e = fwd ? target.focus : target.anchor;
      return (
        comparePoints(ep.start, intersect ? e : s) <= 0 &&
        comparePoints(intersect ? s : e, ep.end) <= 0
      );
    }
    return 'path' in target && 'offset' in target
      ? comparePoints(ep.start, target) <= 0 &&
          comparePoints(target, ep.end) <= 0
      : false;
  };

  const getTextRange = () => {
    const sel = getSel();
    return sel?.kind === 'text'
      ? { anchor: sel.anchor, focus: sel.focus }
      : null;
  };

  const readSelectionHelper: ReadSelectionHelper = Object.assign(
    () =>
      getSel() as
        | (Selection & {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          })
        | null,
    {
      contains: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => matchSelectionTarget(target, false),
      grid: (target?: unknown) => {
        const sel = (
          target !== undefined ? target : getSel()
        ) as Selection | null;
        if (!sel || sel.kind !== 'grid') return null;
        const paths = 'paths' in sel ? sel.paths : undefined;
        const cellPaths =
          Array.isArray(paths) && paths.length
            ? validPaths(paths)
            : rectanglePaths(sel);
        return {
          ...sel,
          cellPaths,
        };
      },
      intersects: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => matchSelectionTarget(target, true),
      isAcrossBlocks: () => {
        const ep = getOrderedEndpoints();
        return Boolean(ep && ep.start.path[0] !== ep.end.path[0]);
      },
      isAtBlockEnd: () => {
        const ep = getOrderedEndpoints();
        if (!ep || ep.end.path.length === 0) return false;
        const focusPath = ep.end.path;
        const block = read.node(focusPath.slice(0, 1), ep.root);
        const lastLeaf = read.node(focusPath, ep.root);
        if (
          !block ||
          !isElementNode(block) ||
          !lastLeaf ||
          isElementNode(lastLeaf) ||
          ep.end.offset !== lastLeaf.text.length
        ) {
          return false;
        }
        let cur: Descendant = block;
        for (let depth = 1; depth < focusPath.length; depth += 1) {
          if (
            !isElementNode(cur) ||
            focusPath[depth] !== cur.children.length - 1
          ) {
            return false;
          }
          cur = cur.children[focusPath[depth]];
        }
        return true;
      },
      isCollapsed: () => {
        const sel = getSel();
        return (
          !sel ||
          sel.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) === 0
        );
      },
      isExpanded: () => !readSelectionHelper.isCollapsed(),
      isValid: () => getSel() !== null,
      nodeMode: () => {
        const sel = getSel();
        return sel?.kind === 'node' ? (sel.mode ?? 'block') : null;
      },
      nodes: (opts?: Record<string, unknown>) => {
        const sel = getSel();
        if (!sel || (sel.kind !== 'node' && sel.kind !== 'grid')) return [];
        const root = explicitRootOf(opts) ?? explicitRootOf(sel);
        const match = isFunction(opts?.match)
          ? (opts.match as (node: Descendant, path: Path) => boolean)
          : undefined;
        const out: Array<readonly [Descendant, Path]> = [];
        for (const p of sel.kind === 'grid' ? gridPaths(sel) : sel.paths) {
          const n = read.node(p, root);
          if (n && (!match || match(n, p))) {
            out.push([n, p] as const);
          }
        }
        return out;
      },
      range: getTextRange,
      ranges: () => {
        const sel = getSel();
        if (sel?.kind === 'grid') {
          return readSelectionHelper.nodes().flatMap(([, path]) => {
            const anchor = read.points.start(path, sel.root);
            const focus = read.points.end(path, sel.root);
            return anchor && focus ? [{ anchor, focus }] : [];
          });
        }
        const r = getTextRange();
        return r ? [r] : [];
      },
      value: getSel,
    }
  );

  const getCoordinator = () => getEditorHistoryCoordinator(rt.getEditor());
  const getHistoryPending = (): 'redo' | 'undo' | null =>
    getCoordinator()?.pending?.() ?? rt.getHistoryPort()?.pending?.() ?? null;
  const historyCan = (method: 'canRedo' | 'canUndo') => () =>
    !rt.isWriteBlocked() &&
    (getCoordinator()?.[method]() ?? rt.getHistoryPort()?.[method]() ?? false);
  const canRedo = historyCan('canRedo');
  const canUndo = historyCan('canUndo');
  const readHistoryHelper = Object.assign(
    (): HistoryReadSnapshot =>
      rt.getHistoryPort()?.getSnapshot?.() ?? {
        pending: getHistoryPending,
        redos: [],
        undos: [],
      },
    {
      canRedo,
      canUndo,
      hasRedo: canRedo,
      hasUndo: canUndo,
      pending: getHistoryPending,
    }
  );

  const fastChunks = (root?: string) => {
    const targetRoot = root ?? scopedRoot;
    return !rt.isDestroyed() &&
      !rt.isProjected() &&
      !rt.hasReadMiddleware('children') &&
      (targetRoot === undefined || targetRoot === 'main')
      ? getDocMainChunks(rt.getSession().valueRef)
      : null;
  };

  const resolveCollection = (collection: any) => {
    const key = isString(collection)
      ? collection
      : String(collection?.key ?? collection?.name ?? '');
    return isSafeObjectKey(key)
      ? getOwn(rt.getProjectedRead().records, key)
      : undefined;
  };

  const getRecord = (collection: any, id?: string) => {
    const col = resolveCollection(collection);
    return id === undefined ? col : getOwn(col, id);
  };

  const sessionNum = (k: 'docVersion' | 'selectionVersion' | 'version') => () =>
    rt.isDestroyed() ? 0 : rt.getSession()[k];
  const getVersion = sessionNum('version');

  interface TextSegment {
    readonly end: number;
    readonly path: Path;
    readonly start: number;
    readonly text: string;
  }

  const findEnclosingBlockPath = (leafPath: Path, root?: string): Path => {
    const schema = getSchema();
    for (let len = leafPath.length - 1; len >= 1; len -= 1) {
      const ancPath = leafPath.slice(0, len);
      const anc = read.node(ancPath, root);
      if (anc && isElementNode(anc) && !schema.isInline(anc.type)) {
        return ancPath;
      }
    }
    return leafPath.slice(0, 1);
  };

  const findEdgeTraversableLeaf = (
    node: Descendant,
    path: Path,
    fromEnd: boolean,
    voids: boolean
  ): readonly [TextNode, Path] | null => {
    if (isTextNode(node)) return [node, path];
    if (!voids && getSchema().isVoid(node.type)) return null;
    return findInListDir(node.children, fromEnd, (child, i) =>
      findEdgeTraversableLeaf(child, [...path, i], fromEnd, voids)
    );
  };

  const findAdjacentLeaf = (
    fromPath: Path,
    dirReverse: boolean,
    voids: boolean,
    root?: string
  ): {
    readonly crossedVoid: boolean;
    readonly leaf: TextNode;
    readonly path: Path;
  } | null => {
    const schema = getSchema();
    let curPath = fromPath;
    let crossedVoid = false;
    while (curPath.length > 0) {
      const parentPath = curPath.slice(0, -1);
      const idx = curPath.at(-1) ?? 0;
      const siblings = readNodesHelper.children(parentPath, root);
      const inc = dirReverse ? -1 : 1;
      for (
        let sibIdx = idx + inc;
        sibIdx >= 0 && sibIdx < siblings.length;
        sibIdx += inc
      ) {
        const sib = siblings[sibIdx];
        if (!voids && isElementNode(sib) && schema.isVoid(sib.type)) {
          crossedVoid = true;
          continue;
        }
        const hit = findEdgeTraversableLeaf(
          sib,
          [...parentPath, sibIdx],
          dirReverse,
          voids
        );
        if (hit) {
          return { crossedVoid, leaf: hit[0], path: hit[1] };
        }
      }
      curPath = parentPath;
    }
    return null;
  };

  const collectBlockRuns = (
    blockPath: Path,
    voids: boolean,
    root?: string
  ): Array<Array<{ readonly leaf: TextNode; readonly path: Path }>> => {
    const block = read.node(blockPath, root);
    if (!block) return [];
    const schema = getSchema();
    const runs: Array<Array<{ readonly leaf: TextNode; readonly path: Path }>> =
      [];
    let curRun: Array<{ readonly leaf: TextNode; readonly path: Path }> = [];
    const flush = () => {
      if (curRun.length > 0) {
        runs.push(curRun);
        curRun = [];
      }
    };
    const visit = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        curRun.push({ leaf: node, path });
        return;
      }
      if (!voids && schema.isVoid(node.type)) {
        flush();
        return;
      }
      if (path.length > blockPath.length && !schema.isInline(node.type)) {
        flush();
        return;
      }
      for (let i = 0; i < node.children.length; i += 1) {
        visit(node.children[i], [...path, i]);
      }
    };
    visit(block, blockPath);
    flush();
    return runs;
  };

  const mapLogicalOffsetToPoint = (
    segments: readonly TextSegment[],
    logicalOffset: number,
    boundary: 'backward' | 'forward'
  ): Point => {
    let consumed = 0;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const end = consumed + seg.text.length;
      if (logicalOffset < end) {
        return {
          offset: seg.start + (logicalOffset - consumed),
          path: seg.path,
        };
      }
      if (logicalOffset === end) {
        if (i === segments.length - 1 || boundary === 'backward') {
          return { offset: seg.end, path: seg.path };
        }
        const next = segments[i + 1];
        return { offset: next.start, path: next.path };
      }
      consumed = end;
    }
    const last = segments.at(-1);
    return last
      ? { offset: last.end, path: last.path }
      : { offset: 0, path: [] };
  };

  const edgePoint =
    (last: boolean) =>
    (target?: Path | Descendant, root?: string): Point | null => {
      const path =
        target === undefined || Array.isArray(target)
          ? (target ?? [])
          : readNodesHelper.path(target, root);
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
      const resolved = root ?? scopedRoot;
      return isTextNode(cur)
        ? {
            offset: last ? cur.text.length : 0,
            path: p,
            ...(resolved ? { root: resolved } : {}),
          }
        : null;
    };

  const resolveRangeEdgePoint = (
    loc: Path | Point | RangeLike | Descendant | NodeKey | string,
    edge: 'end' | 'start',
    root?: string
  ): Point | null => {
    if (isPointLike(loc)) {
      const r = root ?? loc.root;
      const leaf = read.node(loc.path, r);
      if (!leaf || !isTextNode(leaf)) return null;
      return {
        offset: Math.max(0, Math.min(leaf.text.length, loc.offset)),
        path: loc.path,
        ...(r !== undefined ? { root: r } : {}),
      };
    }
    if (isRangeLike(loc)) {
      const r = root ?? loc.root ?? trySelectionRoot(loc);
      const [start, end] = orderRangePoints(loc.anchor, loc.focus);
      return resolveRangeEdgePoint(edge === 'start' ? start : end, edge, r);
    }
    const targetPath = Array.isArray(loc)
      ? loc
      : readNodesHelper.path(loc, root);
    if (!targetPath) return null;
    const pt =
      edge === 'start'
        ? read.points.start(targetPath, root)
        : read.points.end(targetPath, root);
    return pt && root !== undefined ? { ...pt, root } : pt;
  };

  const stepPoint = (
    reverse: boolean,
    target: Path | Point | RangeLike | Descendant | NodeKey | string,
    optsOrRoot?: string | PointStepOptions
  ): Point | null => {
    const opts = isString(optsOrRoot)
      ? { root: optsOrRoot }
      : (optsOrRoot ?? {});
    const targetRoot = opts.root ?? locationRoot(target);
    const unit = opts.unit ?? 'offset';
    const distance = Math.max(1, opts.distance ?? 1);
    const voids = Boolean(opts.voids);
    const attachRoot = (pt: Point): Point =>
      targetRoot !== undefined ? { ...pt, root: targetRoot } : pt;

    let originPt: Point | null = null;
    if (isPointLike(target) || isRangeLike(target)) {
      const point = isPointLike(target)
        ? target
        : orderRangePoints(target.anchor, target.focus)[reverse ? 0 : 1];
      const leaf = read.node(point.path, targetRoot);
      if (!leaf || !isTextNode(leaf)) return null;
      originPt = {
        offset: Math.max(0, Math.min(leaf.text.length, point.offset)),
        path: point.path,
      };
    } else {
      const targetPath = Array.isArray(target)
        ? target
        : readNodesHelper.path(target, targetRoot);
      if (!targetPath || targetPath.length === 0) return null;
      const edgePt = reverse
        ? read.points.start(targetPath, targetRoot)
        : read.points.end(targetPath, targetRoot);
      if (edgePt) {
        originPt = { offset: edgePt.offset, path: edgePt.path };
      } else {
        const adj = findAdjacentLeaf(targetPath, reverse, voids, targetRoot);
        if (!adj) return null;
        return attachRoot({
          offset: reverse ? adj.leaf.text.length : 0,
          path: adj.path,
        });
      }
    }

    if (unit === 'offset' || unit === 'character') {
      let cur = originPt;
      for (let s = 0; s < distance; s += 1) {
        const leaf = read.node(cur.path, targetRoot);
        if (!leaf || !isTextNode(leaf)) return null;
        const character = unit === 'character';
        if (reverse ? cur.offset > 0 : cur.offset < leaf.text.length) {
          cur = {
            offset: character
              ? stepCharacterOffset(leaf.text, cur.offset, reverse)
              : cur.offset + (reverse ? -1 : 1),
            path: cur.path,
          };
          continue;
        }
        const adjacent = findAdjacentLeaf(cur.path, reverse, voids, targetRoot);
        if (!adjacent) return null;
        const sameBlock =
          character &&
          !adjacent.crossedVoid &&
          pathCompare(
            findEnclosingBlockPath(cur.path, targetRoot),
            findEnclosingBlockPath(adjacent.path, targetRoot)
          ) === 0;
        const { text } = adjacent.leaf;
        const edge = reverse ? text.length : 0;
        cur = {
          offset:
            sameBlock && text.length > 0
              ? stepCharacterOffset(text, edge, reverse)
              : edge,
          path: adjacent.path,
        };
      }
      return attachRoot(cur);
    }

    // unit === 'word' | 'line' | 'block'
    let d = 0;
    let best: Point | null = null;
    let curLeafPath: Path | null = originPt.path;
    let isFirstBlock = true;
    const boundary = reverse ? 'forward' : 'backward';

    while (curLeafPath && d <= distance) {
      const blockPath = findEnclosingBlockPath(curLeafPath, targetRoot);
      const runs = collectBlockRuns(blockPath, voids, targetRoot);
      const orderedRuns = reverse ? [...runs].reverse() : runs;
      let edgeLeafPath: Path = curLeafPath;

      for (const run of orderedRuns) {
        if (run.length === 0) continue;
        const segments: TextSegment[] = [];
        for (const { path, leaf } of run) {
          const cmp = isFirstBlock
            ? pathCompare(path, originPt.path)
            : undefined;
          if (cmp !== undefined && (reverse ? cmp > 0 : cmp < 0)) continue;
          const start = cmp === 0 && !reverse ? originPt.offset : 0;
          const end = cmp === 0 && reverse ? originPt.offset : leaf.text.length;
          segments.push({
            path,
            start,
            end,
            text: cmp === 0 ? leaf.text.slice(start, end) : leaf.text,
          });
        }
        if (segments.length === 0) continue;
        const firstSeg = segments[0];
        const lastSeg = segments.at(-1);
        if (!firstSeg || !lastSeg) continue;
        edgeLeafPath = reverse ? firstSeg.path : lastSeg.path;

        let runPoints: Point[];
        if (unit === 'line' || unit === 'block') {
          const runStart: Point = {
            offset: firstSeg.start,
            path: firstSeg.path,
          };
          const runEnd: Point = { offset: lastSeg.end, path: lastSeg.path };
          runPoints =
            comparePoints(runStart, runEnd) === 0
              ? [runStart]
              : reverse
                ? [runEnd, runStart]
                : [runStart, runEnd];
        } else {
          const text = segments.map((s) => s.text).join('');
          runPoints = wordPositions(text, reverse).map((pos) =>
            mapLogicalOffsetToPoint(segments, pos, boundary)
          );
        }

        for (const pt of runPoints) {
          if (d === 0 && comparePoints(pt, originPt) === 0) {
            d = 1;
            continue;
          }
          if (d === 0) d = 1;
          if (d > distance) break;
          best = pt;
          d += 1;
        }
        if (d > distance) break;
      }

      if (d > distance) break;
      isFirstBlock = false;
      const adj = findAdjacentLeaf(edgeLeafPath, reverse, voids, targetRoot);
      if (!adj) break;
      curLeafPath = adj.path;
    }

    return best ? attachRoot(best) : null;
  };

  function selectionSlice(selection: Selection | null): ContentSlice {
    const root = selection && 'root' in selection ? selection.root : undefined;
    const nodes = read.children(root ?? undefined);
    let content: readonly Descendant[];
    if (selection?.kind === 'node') {
      content = selection.paths.flatMap((path) => {
        const node = getNodeAt(nodes, path);
        return node ? [cloneValue(node)] : [];
      });
    } else if (selection && (selection.kind === 'text' || !selection.kind)) {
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
      const block = nodes[anchor.path[0] ?? 0];
      content = block ? [cloneValue(block)] : [];
    } else {
      content = nodes.map((node) => cloneValue(node));
    }
    return { content, openEnd: 0, openStart: 0 };
  }

  const read = Object.assign(<T>(fn: (state: EditorRead) => T): T => fn(read), {
    blockAt: (index: number, root?: string) => {
      if (rt.isDestroyed()) return null;
      const c = fastChunks(root);
      return (c ? chunkedGet(c, index) : read.children(root)[index]) ?? null;
    },
    blockCount: (root?: string) =>
      rt.isDestroyed()
        ? 0
        : (fastChunks(root)?.length ?? read.children(root).length),
    children: (root?: string) =>
      withReadMw(
        'children',
        root,
        (resolvedRoot: unknown): readonly Descendant[] => {
          const targetRoot = isString(resolvedRoot)
            ? resolvedRoot
            : resolvedRoot === undefined
              ? scopedRoot
              : undefined;
          const v = rt.getProjectedRead();
          return (
            getDocRootNodes(
              v,
              targetRoot === 'main' ? undefined : targetRoot
            ) ?? EMPTY_CHILDREN
          );
        }
      ),
    chunks: fastChunks,
    docVersion: sessionNum('docVersion'),
    fragment: (at?: Selection | Path) => {
      const target = at ?? read.selection();
      if (Array.isArray(target)) {
        if (target.length === 0) return read.children();
        const n = read.node(target);
        return n ? [cloneValue(n)] : [];
      }
      return target
        ? selectionSlice(target as Selection).content
        : read.children();
    },
    getField: <T = unknown>(field: {
      readonly collab?: string;
      readonly initial: () => T;
      readonly key?: string;
      readonly persist?: {
        readonly decode?: (raw: unknown) => T;
        readonly encode?: (value: T) => unknown;
      };
    }): T => {
      if (rt.isDestroyed()) return field.initial();
      const key = isString(field.key) ? field.key : undefined;
      if (key && (field.persist !== undefined || field.collab === 'shared')) {
        return readPersistedStateField(
          rt.getProjectedRead(),
          key,
          field,
          'read'
        );
      }
      const { stateFields } = rt.getSession();
      return stateFields.has(field)
        ? (stateFields.get(field) as T)
        : field.initial();
    },
    history: readHistoryHelper,
    index: <T>(
      index: {
        readonly compute?: (ctx: any, arg?: any) => T;
        readonly equals?: (a: any, b: any) => boolean;
      },
      arg?: any
    ): T => {
      if (!index || !isFunction(index.compute)) {
        return undefined as T;
      }
      const session = rt.getSession();
      const byIndex = getOrInit(
        indexCache,
        session,
        () => new Map<object, IndexArgCache>()
      );
      const argCache = getOrInit(byIndex, index, () => ({
        objects: new WeakMap<object, IndexCacheEntry>(),
        primitives: new Map<unknown, IndexCacheEntry>(),
      }));
      const cache =
        isObj(arg) || isFunction(arg) ? argCache.objects : argCache.primitives;
      const prevEntry = cache.get(arg);
      const { readEpoch, version } = session;
      const projected = rt.isProjected();
      const projectedView = projected ? rt.getProjectedRead() : undefined;
      if (
        prevEntry &&
        prevEntry.version === version &&
        prevEntry.readEpoch === readEpoch &&
        (!projected || prevEntry.projectedView === projectedView)
      ) {
        return prevEntry.value as T;
      }
      const next = index.compute(read, arg);
      const resolved =
        prevEntry &&
        isFunction(index.equals) &&
        index.equals(prevEntry.value, next)
          ? (prevEntry.value as T)
          : next;
      const nextEntry: IndexCacheEntry = {
        projectedView,
        readEpoch,
        value: resolved,
        version,
      };
      cache.set(arg, nextEntry);
      return resolved;
    },
    key: (at: Path | Descendant | string, root?: string) => {
      if (rt.isDestroyed() || isString(at)) return null;
      const target = Array.isArray(at)
        ? read.node(at as Path, root)
        : (at as Descendant);
      return target ? rt.getSession().getNodeKey(target) : null;
    },
    lastCommit: rt.getLastCommit,
    marks: () => {
      const view = rt.getProjectedRead();
      if (!isSelectionInScope(view)) return null;
      const sel = view.selection;
      const extractLeafMarks = (
        leaf: Descendant | null
      ): Record<string, unknown> | null => {
        if (!leaf || !isTextNode(leaf)) return null;
        let out: Record<string, unknown> | null = null;
        for (const k in leaf) {
          if (k === 'text' || !Object.hasOwn(leaf, k)) continue;
          const v = (leaf as Readonly<Record<string, unknown>>)[k];
          if (v !== undefined && v !== false) {
            (out ??= {})[k] = v;
          }
        }
        return out;
      };
      const cells = selectedCells(sel, read.node);
      if (cells) {
        let shared: Record<string, unknown> | undefined;
        for (const at of cells.paths) {
          for (const [leaf] of collectNodes({
            at,
            root: cells.root,
            match: isTextNode,
          })) {
            if (!shared) {
              shared = extractLeafMarks(leaf) ?? {};
            } else {
              for (const key of Object.keys(shared)) {
                if (!sameValue(leaf[key], shared[key])) delete shared[key];
              }
            }
            if (Object.keys(shared).length === 0) return shared;
          }
        }
        return shared ?? {};
      }
      if (view.storedMarks !== null) return view.storedMarks;
      if (!sel || sel.kind !== 'text') return null;
      const pathCmp = pathCompare(sel.anchor.path, sel.focus.path);
      if (pathCmp === 0) {
        return extractLeafMarks(read.node(sel.anchor.path, sel.root));
      }
      const [start, end] =
        pathCmp < 0 ? [sel.anchor, sel.focus] : [sel.focus, sel.anchor];
      for (const [node, path] of collectNodes({ at: sel, root: sel.root })) {
        if (!isTextNode(node)) continue;
        const cmpS = pathCompare(path, start.path);
        const cmpE = pathCompare(path, end.path);
        if (cmpS < 0 || cmpE > 0) continue;
        if (
          cmpS === 0 &&
          node.text.length > 0 &&
          start.offset >= node.text.length
        ) {
          continue;
        }
        if (cmpE === 0 && end.offset === 0) continue;
        return extractLeafMarks(node);
      }
      return extractLeafMarks(read.node(start.path, sel.root));
    },
    meta: () => rt.getProjectedRead().meta,
    node: (at: Path, root?: string) =>
      rt.isDestroyed()
        ? null
        : fastChunks(root)
          ? getNodeAtDoc(rt.getSession().valueRef, at, undefined)
          : getNodeAt(read.children(root), at),
    nodes: readNodesHelper,
    persisted: (persistedOpts?: { readonly selection?: boolean }) => ({
      document: read.value() as DocumentValue & {
        readonly children: ReadonlyArray<
          ElementNode & { readonly children: readonly any[] }
        >;
      },
      schema: read.schema.identity(),
      ...(persistedOpts?.selection ? { selection: read.selection() } : {}),
    }),
    points: {
      after: (
        target: Path | Point | RangeLike | Descendant | NodeKey | string,
        opts?: string | PointStepOptions
      ) => stepPoint(false, target, opts),
      before: (
        target: Path | Point | RangeLike | Descendant | NodeKey | string,
        opts?: string | PointStepOptions
      ) => stepPoint(true, target, opts),
      end: edgePoint(true),
      start: edgePoint(false),
    },
    ranges: {
      get: (
        anchorOrAt?: Path | Point | RangeLike | Descendant | NodeKey | string,
        focusOrRoot?:
          | Path
          | Point
          | RangeLike
          | Descendant
          | NodeKey
          | string
          | null,
        rootArg?: string
      ) => {
        let toLoc:
          | Path
          | Point
          | RangeLike
          | Descendant
          | NodeKey
          | string
          | undefined;
        let explicitRoot = rootArg;
        if (isString(focusOrRoot)) {
          const docRoots = rt.getProjectedRead().roots;
          const isRootName =
            rootArg === undefined &&
            (focusOrRoot === 'main' ||
              Object.hasOwn(docRoots, focusOrRoot) ||
              !findByKeyOrRef(focusOrRoot, rootArg));
          if (isRootName) {
            explicitRoot = focusOrRoot;
          } else {
            toLoc = focusOrRoot;
          }
        } else if (focusOrRoot !== undefined && focusOrRoot !== null) {
          toLoc = focusOrRoot;
        }

        const single =
          toLoc === undefined && isRangeLike(anchorOrAt)
            ? anchorOrAt
            : undefined;
        const resolvedRoot =
          explicitRoot ??
          locationRoot(anchorOrAt) ??
          (anchorOrAt === undefined ? undefined : locationRoot(toLoc));
        const anchor = resolveRangeEdgePoint(
          single?.anchor ?? anchorOrAt ?? [],
          'start',
          resolvedRoot
        );
        const focus = resolveRangeEdgePoint(
          anchorOrAt === undefined
            ? []
            : (single?.focus ?? toLoc ?? anchorOrAt),
          'end',
          resolvedRoot
        );
        if (!anchor || !focus) return null;
        return {
          anchor,
          focus,
          ...(resolvedRoot !== undefined ? { root: resolvedRoot } : {}),
        };
      },
    },
    readOnly: rt.isReadOnly,
    record: getRecord,
    records: Object.assign(() => rt.getProjectedRead().records, {
      entries: (collection: any) =>
        Object.entries(resolveCollection(collection) ?? {}),
      get: getRecord,
      list: (collection: any) =>
        Object.values(resolveCollection(collection) ?? {}),
    }),
    revision: getVersion,
    root: (name: string) => {
      if (!isSafeObjectKey(name)) {
        return undefined as unknown as readonly Descendant[];
      }
      if (name === 'main') return read.children('main');
      return getOwn(
        rt.getProjectedRead().roots,
        name
      ) as unknown as readonly Descendant[];
    },
    roots: () => {
      const projected = rt.getProjectedRead();
      const allRoots = projected.roots;
      const rootNames = Object.keys(allRoots);
      if (rootNames.length === 0) return [];
      const session = rt.getSession();
      countWork('orderedRoots', rootNames.length);
      const ownersByRoot = new Map<
        string,
        Array<{
          readonly key: NodeKey;
          readonly path: Path;
          readonly root: string;
          readonly slot: string;
        }>
      >();
      for (const name of rootNames) {
        ownersByRoot.set(name, []);
      }
      const collectOwners = (
        nodes: readonly Descendant[],
        ownerRoot: string,
        prefix: Path
      ): void => {
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          if (!isElementNode(n)) continue;
          const p = [...prefix, i];
          const rec = n as Readonly<Record<string, unknown>>;
          for (const field of ['childRoots', 'contentRoots'] as const) {
            const map = rec[field];
            if (!map || typeof map !== 'object') continue;
            for (const [slot, target] of Object.entries(
              map as Record<string, unknown>
            )) {
              if (!isString(target)) continue;
              countWork('ownerPathWalks');
              const list = ownersByRoot.get(target);
              if (!list) continue;
              if (
                !list.some((o) => {
                  countWork('rootListCompares');
                  return (
                    o.root === ownerRoot &&
                    o.slot === slot &&
                    pathCompare(o.path, p) === 0
                  );
                })
              ) {
                list.push({
                  key: session.getNodeKey(n),
                  path: p,
                  root: ownerRoot,
                  slot,
                });
              }
            }
          }
          if (n.children.length > 0) {
            collectOwners(n.children, ownerRoot, p);
          }
        }
      };
      collectOwners(projected.children, 'main', []);
      for (const name of rootNames) {
        if (!Object.hasOwn(allRoots, name)) continue;
        const nodes = allRoots[name];
        if (Array.isArray(nodes)) {
          collectOwners(nodes, name, []);
        }
      }
      return rootNames.map((root) => ({
        owners: ownersByRoot.get(root) ?? [],
        root,
      }));
    },
    selection: readSelectionHelper,
    selectionVersion: sessionNum('selectionVersion'),
    slice: {
      export: ({ at }: { at?: Selection } = {}): ContentSlice => {
        const selection =
          at && !at.kind
            ? { ...at, kind: 'text' as const }
            : (at ?? read.selection());
        const slice = withReadMw('slice.export', { selection }, () =>
          selectionSlice(selection)
        );
        const source = read.value().roots ?? {};
        const roots: Record<string, readonly Descendant[]> = { ...slice.roots };
        function collect(nodes: readonly Descendant[]) {
          findElement(nodes, (node) => {
            for (const key of Object.values(node.childRoots ?? {})) {
              if (
                !isString(key) ||
                !isSafeObjectKey(key) ||
                !Object.hasOwn(source, key) ||
                Object.hasOwn(roots, key)
              ) {
                continue;
              }
              const children = cloneValue(source[key]);
              roots[key] = children;
              collect(children);
            }
            return null;
          });
        }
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
        const rawNodes: readonly Descendant[] = Array.isArray(input)
          ? (input as readonly Descendant[])
          : input &&
              typeof input === 'object' &&
              Array.isArray((input as { readonly content?: unknown }).content)
            ? (input as { readonly content: readonly Descendant[] }).content
            : [];
        const parentType =
          options?.parentType ??
          (isString(options?.parent)
            ? options.parent
            : options?.parent && typeof options.parent === 'object'
              ? options.parent.type
              : 'root');
        const fitNodesForParent = (
          nodes: readonly Descendant[],
          targetParentType: string
        ): Descendant[] => {
          const out: Descendant[] = [];
          const pendingInline: Descendant[] = [];
          const flushInline = () => {
            if (pendingInline.length === 0) return;
            const wrapper = schema.createDefaultChild(targetParentType);
            if (isElementNode(wrapper)) {
              out.push({
                ...cloneValue(wrapper),
                children: [...pendingInline],
              });
            } else {
              out.push(...pendingInline);
            }
            pendingInline.length = 0;
          };
          const allowsText = schema.allowsElementType(targetParentType, 'text');
          const expectsBlock =
            !allowsText && schema.isBlockContent(targetParentType);
          for (const node of nodes) {
            if (isTextNode(node)) {
              const cloned = cloneValue(node);
              if (allowsText) {
                out.push(cloned);
              } else if (expectsBlock) {
                pendingInline.push(cloned);
              }
              continue;
            }
            if (isElementNode(node)) {
              if (schema.isInline(node.type)) {
                const cloned: ElementNode = {
                  ...cloneValue(node),
                  children: fitNodesForParent(node.children, node.type),
                };
                if (schema.allowsElementType(targetParentType, node.type)) {
                  out.push(cloned);
                } else if (expectsBlock) {
                  pendingInline.push(cloned);
                }
                continue;
              }
              flushInline();
              if (schema.allowsElementType(targetParentType, node.type)) {
                out.push({
                  ...cloneValue(node),
                  children: schema.isVoid(node.type)
                    ? cloneValue(node.children)
                    : fitNodesForParent(node.children, node.type),
                });
              } else {
                const unwrapped = fitNodesForParent(
                  node.children,
                  targetParentType
                );
                out.push(...unwrapped);
              }
            }
          }
          flushInline();
          return out;
        };
        return fitNodesForParent(rawNodes, parentType);
      },
    },
    text: {
      string: (at?: Path | Selection, root?: string) =>
        withReadMw('text.string', { at, root }, (r: unknown) =>
          r && typeof r === 'object' && !Array.isArray(r)
            ? readNodesHelper.string(
                (r as { at?: Path | Selection; root?: string }).at,
                (r as { at?: Path | Selection; root?: string }).root
              )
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
              if (resolved === undefined || resolved === null) {
                return { admitted: true };
              }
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
          const explicitRoot = explicitRootOf(opts);
          const nodeArg = opts?.node;

          let targetRoot: string | undefined =
            explicitRoot ??
            (nodeArg === undefined ? (selRoot ?? scopedRoot) : scopedRoot);
          let resolvedNodePath: Path | null = null;

          if (nodeArg !== undefined) {
            if (Array.isArray(nodeArg)) {
              resolvedNodePath = nodeArg as Path;
            } else {
              const direct = findByKeyOrRef(nodeArg, targetRoot);
              if (direct) {
                const [node, path] = direct;
                resolvedNodePath = path;
                if (targetRoot === undefined && read.node(path) !== node) {
                  targetRoot =
                    searchRoots(rt, (root) =>
                      read.node(path, root) === node ? root : null
                    ) ?? undefined;
                }
              }
            }
            if (!resolvedNodePath) return [];
          }

          const sameRootAsSel = (selRoot ?? 'main') === (targetRoot ?? 'main');
          const selectedPaths =
            sel?.kind === 'node' && sameRootAsSel
              ? readSelectionHelper
                  .nodes(targetRoot ? { root: targetRoot } : undefined)
                  .map(([, p]) => p)
              : [];

          let rawPaths: Path[];
          if (resolvedNodePath) {
            rawPaths = selectedPaths.some(
              (candidate) => pathCompare(candidate, resolvedNodePath) === 0
            )
              ? selectedPaths
              : [resolvedNodePath];
          } else if (selectedPaths.length > 0) {
            rawPaths = selectedPaths;
          } else if (sel?.kind === 'text') {
            rawPaths = readNodesHelper
              .blocks({
                at: sel,
                mode: 'lowest',
                ...(targetRoot ? { root: targetRoot } : {}),
              })
              .map(([, blockPath]) => blockPath);
          } else if (sel?.kind === 'grid') {
            rawPaths = [sel.tablePath];
          } else {
            rawPaths = [];
          }

          if (rawPaths.length === 0) return [];

          const sorted = [...rawPaths].sort(pathCompare);
          const kept: Path[] = [];
          for (const p of sorted) {
            const prev = kept.at(-1);
            if (prev && pathStartsWith(p, prev)) continue;
            kept.push(p);
          }

          const keys: NodeKey[] = [];
          for (const p of kept) {
            const node = read.node(p, targetRoot);
            if (!node || !isElementNode(node)) continue;
            const key = read.key(node, targetRoot);
            if (key !== null) keys.push(key);
          }
          return keys;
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
        const lookupInRoot = (
          rootName: string | undefined
        ): Readonly<{
          key: NodeKey;
          path: Path;
          root: string;
        }> | null => {
          const index = getRootNodeLookupIndex(rootName ?? 'main', session);
          const propMap = ensurePropMap(index, property);
          let match = propMap.get(value);
          if (!match && value !== null && typeof value === 'object') {
            for (const [candidate, entry] of propMap) {
              if (sameValue(candidate, value)) {
                match = entry;
                break;
              }
            }
          }
          if (!match) return null;
          return Object.freeze({
            key: session.getNodeKey(match[0]),
            path: match[1],
            root: rootName ?? 'main',
          });
        };
        const explicitRoot = opts?.root;
        if (explicitRoot !== undefined) {
          return lookupInRoot(
            explicitRoot === 'main' ? undefined : explicitRoot
          );
        }
        return lookupInRoot(undefined) ?? searchRoots(rt, lookupInRoot);
      },
    },
    transaction: <T>(fn: (tx: import('./transaction').Transaction) => T) => {
      const source = rt.getEditor();
      const controls = EDITOR_INTERNALS.get(source);
      if (!controls || rt.isDestroyed()) {
        throw new Error('Cannot read a destroyed editor');
      }
      return controls.runReadTransaction(source, fn);
    },
    value: () =>
      withReadMw('value', undefined, () => {
        if (rt.isDestroyed()) {
          return DESTROYED_DOC_VALUE as DocumentValue & {
            readonly children: readonly ElementNode[];
          };
        }
        const doc = snapshotDocument(rt.getDocValue());
        return (
          rt.hasReadMiddleware('children')
            ? { ...doc, children: read.children() }
            : doc
        ) as DocumentValue & { readonly children: readonly ElementNode[] };
      }),
    version: getVersion,
  }) as unknown as EditorRead;

  Object.defineProperties(read, {
    schema: { configurable: true, enumerable: true, get: getSchema },
    view: {
      configurable: true,
      enumerable: true,
      get: (): EditorReadView => ({
        ...rt.getProjectedRead(),
        ...(scopedRoot ? { children: read.children() } : {}),
        isFocused: rt.isFocused,
        isReadOnly: rt.isReadOnly,
        isViewing: rt.isViewing,
        root: rt.rootName,
      }),
    },
  });

  return new Proxy(read as unknown as Record<PropertyKey, unknown>, {
    get(target, prop, receiver) {
      if (prop in target) {
        return Reflect.get(target, prop, receiver);
      }
      if (isString(prop) && prop !== 'then' && prop !== 'toJSON') {
        const ed = rt.getEditor();
        const entry = ed?.kit?.pluginsByKey?.get(prop);
        if (entry?.handle) {
          const inst = ed.plugin(entry.handle);
          return inst?.installed ? (inst.read ?? inst.api) : undefined;
        }
      }
      return undefined;
    },
  }) as unknown as EditorRead;
}

interface TransferMovePlan {
  readonly admitted: true;
  readonly fromRoot: string | undefined;
  readonly moves: ReadonlyArray<{
    readonly from: Path;
    readonly to: Path;
  }>;
  readonly text?: {
    readonly point: Point;
    readonly range: RangeLike;
    readonly slice?: ContentSlice;
    readonly value: string;
  };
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
}

export type TransferPlanResult =
  | TransferMovePlan
  | { readonly admitted: false; readonly reason: string };

const normalizeTransferRoot = (root: unknown): string | undefined =>
  isString(root) && root.length > 0 && root !== 'main' ? root : undefined;

const collectTransferVetoes = (
  editor: ReturnType<EditorSurfaceRuntime['getEditor']>
): ReadonlyArray<(input: Record<string, unknown>, ed: unknown) => unknown> => {
  const out: Array<(input: Record<string, unknown>, ed: unknown) => unknown> =
    [];
  for (const entry of editor.kit.pluginsOrdered) {
    const contribs = entry.handle.spec.contributions;
    if (!Array.isArray(contribs)) continue;
    for (const item of contribs) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as {
        readonly point?: { readonly id?: unknown };
        readonly value?: unknown;
      };
      if (rec.point?.id === 'transfer.veto' && isFunction(rec.value)) {
        out.push(
          rec.value as (input: Record<string, unknown>, ed: unknown) => unknown
        );
      }
    }
  }
  return out;
};

const isSetStructuredContentRoot = (
  rt: EditorSurfaceRuntime,
  rootName: string | undefined
): boolean => {
  if (!rootName) return false;
  const setSlotsByType = new Map<string, Set<string>>();
  for (const entry of rt.getEditor().kit.pluginsOrdered) {
    const nodeSpec = entry.handle.spec.node as
      | {
          readonly contentRoots?: Readonly<
            Record<string, { readonly structure?: { readonly kind?: string } }>
          >;
          readonly type?: string;
        }
      | undefined;
    if (!nodeSpec?.contentRoots) continue;
    const nodeType = isString(nodeSpec.type) ? nodeSpec.type : entry.key;
    for (const [slot, cfg] of Object.entries(nodeSpec.contentRoots)) {
      if (cfg?.structure?.kind !== 'set') continue;
      getOrInit(setSlotsByType, nodeType, () => new Set<string>()).add(slot);
    }
  }
  return (
    setSlotsByType.size > 0 &&
    Boolean(findRootOwner(rt.getProjectedRead(), rootName, setSlotsByType))
  );
};

const refuseTransfer = (reason: string): TransferPlanResult => ({
  admitted: false,
  reason,
});

export function evaluateTransferPlan(
  rt: EditorSurfaceRuntime,
  read: EditorRead,
  rawInput: unknown,
  defaultIntent: 'copy' | 'move' = 'move',
  execute = false
): TransferPlanResult {
  if (rt.isDestroyed()) return refuseTransfer('destroyed');
  if (rt.isWriteBlocked()) {
    return refuseTransfer('read-only-target');
  }
  const input = asObject(rawInput) ?? {};
  const intent: 'copy' | 'move' =
    !execute && input.intent === 'copy' ? 'copy' : defaultIntent;
  const sel = read.selection();
  const selRoot =
    sel && 'root' in sel ? normalizeTransferRoot(sel.root) : undefined;
  const explicitRoot = normalizeTransferRoot(input.root);
  const scoped = normalizeTransferRoot(rt.scopedRoot);
  let targetRoot = explicitRoot ?? selRoot ?? scoped;

  const findEntryByKey = (
    key: unknown,
    preferredRoot: string | undefined
  ): readonly [ElementNode, Path, string | undefined] | null => {
    if (key === null || key === undefined) return null;
    const lookup = (root?: string) => {
      const entry = read.nodes.get(key as NodeKey, root);
      return entry && isElementNode(entry[0])
        ? ([entry[0], entry[1], root] as const)
        : null;
    };
    return (
      lookup(preferredRoot) ??
      (preferredRoot === undefined ? searchRoots(rt, lookup) : null)
    );
  };

  const editor = rt.getEditor();
  const { from: sourceEditor } = input;
  const hasSource = Boolean(
    sourceEditor && typeof sourceEditor === 'object' && 'read' in sourceEditor
  );
  const source = hasSource
    ? EDITOR_INTERNALS.get(sourceEditor as typeof editor)
    : undefined;
  const copyFrom =
    source && intent === 'copy' && isRangeLike(input.range)
      ? (sourceEditor as typeof editor)
      : undefined;
  if (hasSource && sourceEditor !== editor) {
    const owner = EDITOR_INTERNALS.get(editor)?.parentEditor ?? editor;
    if (
      !source ||
      (!copyFrom && (source.parentEditor ?? sourceEditor) !== owner) ||
      source.isDestroyed() ||
      (intent === 'move' && source.isReadOnly?.())
    ) {
      return refuseTransfer('policy');
    }
  }
  if (source && !copyFrom) {
    targetRoot = normalizeTransferRoot(source.getViewFlags().root);
  }
  if (isRangeLike(input.range)) {
    const from = copyFrom ?? editor;
    const sourceRead = from.read;
    const { anchor, focus, root } = input.range;
    const fromRoot = normalizeTransferRoot(
      root ??
        anchor.root ??
        focus.root ??
        (copyFrom ? sourceRead.view.root() : targetRoot)
    );
    if (
      [anchor.root, focus.root, root, copyFrom?.read.view.root()].some(
        (r) => r !== undefined && normalizeTransferRoot(r) !== fromRoot
      )
    ) {
      return refuseTransfer('policy');
    }
    const [start, last] =
      comparePoints(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor];
    let end = last;
    const valid = (pt: Point, r?: string, reader = read) => {
      const leaf = reader.node(pt.path, r);
      return (
        isTextNode(leaf) &&
        Number.isSafeInteger(pt.offset) &&
        pt.offset >= 0 &&
        pt.offset <= leaf.text.length
      );
    };
    if (
      !valid(start, fromRoot, sourceRead) ||
      !valid(end, fromRoot, sourceRead)
    ) {
      return refuseTransfer('source-missing');
    }
    if (end.offset === 0 && pathCompare(start.path, end.path) !== 0) {
      end = sourceRead.points.before(end, { root: fromRoot }) ?? end;
    }
    const range = { anchor: start, focus: end, root: fromRoot };
    const value = sourceRead.text.string({ kind: 'text', ...range }, fromRoot);
    if (!value) return refuseTransfer('source-missing');
    const to = input.to as
      | { point?: Point; key?: NodeKey; edge?: string }
      | undefined;
    let point = to?.point;
    if (!point && to?.key) {
      const target = findEntryByKey(to.key, targetRoot);
      if (target) {
        targetRoot = target[2];
        point =
          to.edge === 'before'
            ? read.points.start(target[1], targetRoot)
            : read.points.end(target[1], targetRoot);
      }
    }
    if (!isPointLike(point)) {
      return refuseTransfer('target-missing');
    }
    targetRoot = normalizeTransferRoot(point.root ?? targetRoot);
    if (!valid(point, targetRoot)) {
      return refuseTransfer('target-missing');
    }
    const parent = point.path.slice(0, -1);
    const target = [read.node(parent, targetRoot), parent];
    const vetoInput = {
      edge: 'inside',
      execute,
      from,
      fromRoot,
      intent,
      payload: { kind: 'text', range },
      relation: from === editor ? 'document' : 'foreign',
      target,
      targetRoot,
    };
    if (
      collectTransferVetoes(editor).some((veto) => veto(vetoInput, editor)) ||
      (from !== editor &&
        collectTransferVetoes(from).some((veto) => veto(vetoInput, editor)))
    ) {
      return refuseTransfer('policy');
    }
    if (
      intent === 'move' &&
      fromRoot === targetRoot &&
      comparePoints(start, point) <= 0 &&
      comparePoints(point, end) <= 0
    ) {
      return refuseTransfer('inside-source');
    }
    const lastBlock = sourceRead.node([end.path[0]], fromRoot);
    const slice =
      start.path[0] !== end.path[0] &&
      isElementNode(lastBlock) &&
      sourceRead.schema.getElementSlicePolicy?.(lastBlock.type)?.endMatter
        ? sourceRead.slice.export({ at: { kind: 'text', ...range } })
        : undefined;
    return {
      admitted: true,
      fromRoot,
      moves: [],
      sourceEntries: [],
      targetRoot,
      text: { point, range, value, slice },
    };
  }
  const rawEntries: Array<readonly [ElementNode, Path]> = [];
  if (Array.isArray(input.nodes)) {
    if (input.nodes.length === 0) {
      return refuseTransfer('source-missing');
    }
    for (const key of input.nodes) {
      const found = findEntryByKey(key, targetRoot);
      if (!found) return refuseTransfer('source-missing');
      if (targetRoot === undefined && found[2] !== undefined) {
        targetRoot = found[2];
      }
      rawEntries.push([found[0], found[1]]);
    }
  } else {
    const keys = read.transfer.nodes(
      targetRoot !== undefined ? { root: targetRoot } : undefined
    );
    for (const key of keys) {
      const found = read.nodes.get(key, targetRoot);
      if (found && isElementNode(found[0])) {
        rawEntries.push([found[0], found[1]]);
      }
    }
  }

  if (rawEntries.length === 0) {
    return refuseTransfer('source-missing');
  }

  rawEntries.sort((a, b) => pathCompare(a[1], b[1]));
  const sourceEntries: Array<readonly [ElementNode, Path]> = [];
  for (const entry of rawEntries) {
    const prev = sourceEntries.at(-1);
    if (prev && pathStartsWith(entry[1], prev[1])) continue;
    sourceEntries.push(entry);
  }

  const fromRoot = targetRoot;
  const prefixLength = (path: Path) => {
    const parent = read.node(path, targetRoot);
    return parent && isElementNode(parent)
      ? (editor.kit.schema.nodes.get(parent.type)?.contentPrefix?.length ?? 0)
      : 0;
  };
  if (
    sourceEntries.some(
      ([, path]) =>
        path.length > 1 && (path.at(-1) ?? 0) < prefixLength(path.slice(0, -1))
    )
  ) {
    return refuseTransfer('schema');
  }
  const vetoes = collectTransferVetoes(editor);
  const sourceNodes = sourceEntries.map(([node]) => node);
  const parentKeys = sourceEntries.map(([, path]) =>
    path.length > 1 ? read.key(path.slice(0, -1), targetRoot) : null
  );
  const runVetoes = (
    edge: 'after' | 'before' | 'inside',
    target: readonly [ElementNode, Path],
    side?: 'start' | 'end'
  ): boolean => {
    if (vetoes.length === 0) return false;
    const vetoInput = {
      edge,
      side,
      execute,
      targetRoot,
      fromRoot,
      from: editor,
      intent,
      payload: {
        kind: 'nodes',
        nodes: sourceNodes,
        parentKeys,
      },
      relation: 'document',
      target,
    };
    for (const veto of vetoes) {
      if (veto(vetoInput, editor)) return true;
    }
    return false;
  };

  const blockedRootMove = (parent: Path) =>
    intent === 'move' &&
    parent.length === 0 &&
    isSetStructuredContentRoot(rt, targetRoot);
  const admitTarget = (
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
    if (runVetoes('after', sourceEntries[0])) {
      return refuseTransfer('policy');
    }
    return {
      admitted: true,
      fromRoot,
      moves: [],
      sourceEntries,
      targetRoot,
    };
  }

  if (to === 'next' || to === 'previous') {
    const parentPath = sourceEntries[0][1].slice(0, -1);
    if (
      sourceEntries.some(
        ([, path]) =>
          path.length !== parentPath.length + 1 ||
          pathCompare(path.slice(0, -1), parentPath) !== 0
      )
    ) {
      return refuseTransfer('policy');
    }
    const firstIdx = sourceEntries[0][1].at(-1) ?? 0;
    const lastIdx = sourceEntries.at(-1)?.[1].at(-1) ?? 0;
    if (lastIdx - firstIdx + 1 !== sourceEntries.length) {
      return refuseTransfer('policy');
    }
    if (blockedRootMove(parentPath)) {
      return refuseTransfer('policy');
    }
    const siblings = read.nodes.children(parentPath, targetRoot);
    const edge: 'after' | 'before' = to === 'previous' ? 'before' : 'after';
    if (to === 'previous' ? firstIdx <= 0 : lastIdx >= siblings.length - 1) {
      if (runVetoes(edge, sourceEntries[0])) {
        return refuseTransfer('policy');
      }
      return refuseTransfer('no-op');
    }
    const targetIdx = to === 'previous' ? firstIdx - 1 : lastIdx + 1;
    const targetSibling = siblings[targetIdx];
    if (!targetSibling || !isElementNode(targetSibling)) {
      return refuseTransfer('target-missing');
    }
    const targetPath = [...parentPath, targetIdx];
    if (runVetoes(edge, [targetSibling, targetPath])) {
      return refuseTransfer('policy');
    }
    const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
    const delta = to === 'previous' ? -1 : 1;
    for (let k = 0; k < sourceEntries.length; k++) {
      const index =
        firstIdx + (delta === -1 ? k : sourceEntries.length - 1 - k);
      moves.push({
        from: [...parentPath, index],
        to: [...parentPath, index + delta],
      });
    }
    return admitTarget(edge, targetSibling, targetPath, moves);
  }

  if (typeof to === 'object' && to !== null) {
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
      if (n && isElementNode(n)) targetEntry = [n, toRec.path];
    } else if (toRec.key !== undefined) {
      const found = findEntryByKey(toRec.key, targetRoot);
      if (found) {
        targetEntry = [found[0], found[1]];
        targetRoot = found[2];
      }
    }
    if (!targetEntry) return refuseTransfer('target-missing');
    const [targetNode, targetPath] = targetEntry;
    const sameRoot = fromRoot === targetRoot;
    if (
      sameRoot &&
      sourceEntries.some(
        ([, p]) =>
          pathCompare(p, targetPath) === 0 || pathStartsWith(targetPath, p)
      )
    ) {
      return refuseTransfer('inside-source');
    }
    const containsGroup = (node: Descendant): boolean =>
      isElementNode(node) &&
      (node.type === 'columnGroup' || node.children.some(containsGroup));
    const column = read.nodes.above({
      at: targetPath,
      type: 'column',
      root: targetRoot,
    });
    if (column && sourceNodes.some(containsGroup)) {
      return refuseTransfer('policy');
    }
    if (toRec.side === 'start' || toRec.side === 'end') {
      if (containsGroup(targetNode) || sourceNodes.some(containsGroup)) {
        return refuseTransfer('policy');
      }
      let join: { path: Path; weight: number } | undefined;
      if (column) {
        const path = column[1];
        const group = read.node(path.slice(0, -1), targetRoot);
        if (
          !isElementNode(group) ||
          group.type !== 'columnGroup' ||
          !read.nodes.isContent(column[0])
        ) {
          return refuseTransfer('policy');
        }
        const live = group.children.filter(
          (node) => !hasAuthoredDeleteMark(node)
        );
        if (
          live.length >= 5 ||
          sourceEntries.some(
            ([, src]) => sameRoot && pathStartsWith(src, path.slice(0, -1))
          )
        ) {
          return refuseTransfer('policy');
        }
        const weight = live.reduce(
          (avg, col, i) =>
            avg + ((isNumber(col.width) ? col.width : 1) - avg) / (i + 1),
          0
        );
        join = { path, weight };
      } else if (targetNode.listType && isNumber(targetNode.indent)) {
        const next = read.node(
          [...targetPath.slice(0, -1), (targetPath.at(-1) ?? 0) + 1],
          targetRoot
        );
        if (isNumber(next?.indent) && next.indent > targetNode.indent) {
          return refuseTransfer('policy');
        }
      }
      const hasColumnPlugin =
        editor.kit.pluginsByKey.has('columnGroup') ||
        editor.kit.pluginsByKey.has('column') ||
        (Boolean(editor.kit.schema.element('columnGroup')) &&
          Boolean(editor.kit.schema.element('column')));
      if (!hasColumnPlugin) {
        return refuseTransfer('policy');
      }
      const nonColumnWrappable = new Set([
        'column',
        'columnGroup',
        'detailsSummary',
        'summary',
        'tableCell',
        'tableHeaderCell',
        'tableRow',
        'table_cell',
        'table_row',
        'td',
        'th',
        'tr',
      ]);
      if (
        targetPath.length === 0 ||
        nonColumnWrappable.has(targetNode.type) ||
        sourceEntries.some(
          ([n, p]) =>
            nonColumnWrappable.has(n.type) ||
            (sameRoot && pathStartsWith(p, targetPath))
        )
      ) {
        return refuseTransfer('policy');
      }
      const destParent = targetPath.slice(0, -1);
      if (blockedRootMove(destParent)) {
        return refuseTransfer('policy');
      }
      for (let len = 1; len < targetPath.length; len += 1) {
        const ancestor = read.node(targetPath.slice(0, len), targetRoot);
        if (
          ancestor &&
          isElementNode(ancestor) &&
          ((!join &&
            (ancestor.type === 'column' || ancestor.type === 'columnGroup')) ||
            ancestor.type === 'table' ||
            ancestor.type === 'tableRow' ||
            ancestor.type === 'tableCell' ||
            ancestor.type === 'tableHeaderCell' ||
            ancestor.type === 'tr' ||
            ancestor.type === 'td' ||
            ancestor.type === 'th')
        ) {
          return refuseTransfer('policy');
        }
      }
      const sideEdge: 'after' | 'before' =
        toRec.side === 'start' ? 'before' : 'after';
      if (runVetoes(sideEdge, targetEntry, toRec.side)) {
        return refuseTransfer('policy');
      }
      return admitTarget(sideEdge, targetNode, targetPath, [], {
        column: join,
        side: toRec.side,
        targetEntry,
      });
    }
    const edge: 'after' | 'before' | 'inside' =
      toRec.edge === 'before' || toRec.edge === 'inside' ? toRec.edge : 'after';
    const destParent = edge === 'inside' ? targetPath : targetPath.slice(0, -1);
    if (blockedRootMove(destParent)) {
      return refuseTransfer('policy');
    }
    if (runVetoes(edge, targetEntry)) {
      return refuseTransfer('policy');
    }
    const insertIdx =
      edge === 'inside'
        ? targetNode.children.length
        : (targetPath.at(-1) ?? 0) + (edge === 'after' ? 1 : 0);
    const moves: Array<{ readonly from: Path; readonly to: Path }> = [];
    if (destParent.length) {
      const parent = read.node(destParent, targetRoot);
      if (
        !isElementNode(parent) ||
        insertIdx < prefixLength(destParent) ||
        sourceNodes.some(
          (n) => !editor.kit.schema.canInsert(parent.type, n.type)
        )
      ) {
        return refuseTransfer('schema');
      }
    }
    if (!sameRoot) {
      // Remove from the end so earlier source paths stay valid.
      for (const [, from] of sourceEntries.slice().reverse()) {
        moves.push({ from, to: [...destParent, insertIdx] });
      }
      return admitTarget(edge, targetNode, targetPath, moves);
    }
    const currentPaths: Path[] = sourceEntries.map(([, p]) => p.slice());
    const landing = destParent.slice();
    let nextInsert = insertIdx;
    for (let i = 0; i < currentPaths.length; i += 1) {
      const from = currentPaths[i];
      const fromIndex = from.at(-1) ?? 0;
      const parent = from.slice(0, -1);
      const sameParent = pathCompare(parent, landing) === 0;
      if (sameParent && fromIndex < nextInsert) nextInsert -= 1;
      if (
        pathStartsWith(landing, parent) &&
        landing[parent.length] > fromIndex
      ) {
        landing[parent.length] -= 1;
      }
      const destination = [...landing, nextInsert];
      nextInsert += 1;
      if (pathCompare(from, destination) === 0) continue;
      moves.push({ from, to: destination });
      for (let j = i + 1; j < currentPaths.length; j++) {
        currentPaths[j] =
          mapPath(currentPaths[j], {
            kind: 'moveNode',
            from,
            to: destination,
          }) ?? currentPaths[j];
      }
    }
    if (intent === 'move' && moves.length === 0) {
      return refuseTransfer('no-op');
    }
    return admitTarget(edge, targetNode, targetPath, moves);
  }

  return refuseTransfer('target-missing');
}
