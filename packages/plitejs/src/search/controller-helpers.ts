import type {
  Descendant,
  Editor,
  NamedRootKey,
  NodeKey,
  NodeTextRangeView,
  Path,
  Point,
  Range,
  RootKey,
} from '../index';
import {
  ElementApi,
  PathApi,
  PointApi,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { isTextRun } from '../internal/text-run';
import type { IndexedSearchMatch } from './types';

export const EMPTY_INDEXED_MATCHES: readonly IndexedSearchMatch[] =
  Object.freeze([]);
export const MAX_WINDOW_BLOCKS = 16;
const MAX_PENDING_SHIFTS = 32;

export type RootSearchCache = Readonly<{
  anchorKeys: ReadonlyArray<NodeKey | null>;
  children: readonly Descendant[];
  matches: readonly IndexedSearchMatch[];
}>;

export type RootSegment = Readonly<{
  globalStart: number;
  localEnd: number;
  localStart: number;
  root: RootKey;
}>;

export type RootOwnerEdge = Readonly<{
  ownerPath: Path;
  parentRoot: RootKey;
}>;

type TopLevelShift = {
  delta: number;
  from: number;
};

export type OwnerGraph = Readonly<{
  edgeByRoot: Map<RootKey, RootOwnerEdge>;
  order: readonly NamedRootKey[];
  orderIndex: ReadonlyMap<RootKey, number>;
  parentsWithChildren: ReadonlySet<RootKey>;
  shiftsByParent: Map<RootKey, TopLevelShift[]>;
}>;

const freezePoint = (point: Point): Point =>
  Object.freeze({
    offset: point.offset,
    path: Object.freeze([...point.path]),
    ...(point.root !== undefined ? { root: point.root } : {}),
  });

const freezeRange = (range: Range): Range =>
  Object.freeze({
    anchor: freezePoint(range.anchor),
    focus: freezePoint(range.focus),
  });

export const freezeMatch = (id: string, range: Range): IndexedSearchMatch =>
  Object.freeze({
    id,
    range: freezeRange(range),
  });

export const rootOfPoint = (point: Point): RootKey =>
  point.root ?? MAIN_ROOT_KEY;
const rootOfRange = (range: Range): RootKey =>
  SelectionApi.root(range) ?? MAIN_ROOT_KEY;
export const rootOfMatch = (match: IndexedSearchMatch): RootKey =>
  rootOfRange(match.range);

export const stampRoot = (range: Range, root: RootKey): Range =>
  root === MAIN_ROOT_KEY
    ? range
    : {
        anchor: { ...range.anchor, root },
        focus: { ...range.focus, root },
      };

const shiftPathTop = (path: Path, delta: number): Path =>
  delta === 0 ? path : [path[0] + delta, ...path.slice(1)];

export const shiftMatchTop = (
  match: IndexedSearchMatch,
  delta: number
): IndexedSearchMatch => {
  if (delta === 0) return match;
  const { anchor, focus } = match.range;

  return freezeMatch(match.id, {
    anchor: { ...anchor, path: shiftPathTop(anchor.path, delta) },
    focus: { ...focus, path: shiftPathTop(focus.path, delta) },
  });
};

export const firstNotBefore = <T>(
  items: readonly T[],
  isBefore: (item: T) => boolean,
  start = 0
): number => {
  let low = start;
  let high = items.length;

  while (low < high) {
    const middle = (low + high) >>> 1;

    if (isBefore(items[middle])) low = middle + 1;
    else high = middle;
  }

  return low;
};

export const sameMatch = (
  a: IndexedSearchMatch | undefined,
  b: IndexedSearchMatch | undefined
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.id === b.id &&
    RangeApi.equals(a.range, b.range));

const sameRelativePath = (a: Path, b: Path): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 1; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

export const sameSingleLeafOffsets = (a: Range, b: Range): boolean =>
  a.anchor.offset === b.anchor.offset &&
  a.focus.offset === b.focus.offset &&
  PathApi.equals(a.anchor.path, a.focus.path) &&
  PathApi.equals(b.anchor.path, b.focus.path);

export const isPureTopShiftOfUnchangedBlock = (
  prevChildren: readonly Descendant[] | undefined,
  nextChildren: readonly Descendant[],
  oldRange: Range,
  nextRange: Range
): boolean => {
  if (!prevChildren) return false;
  const oldTop = oldRange.anchor.path[0];
  const nextTop = nextRange.anchor.path[0];

  if (
    oldTop === undefined ||
    nextTop === undefined ||
    oldTop !== oldRange.focus.path[0] ||
    nextTop !== nextRange.focus.path[0]
  ) {
    return false;
  }

  return (
    prevChildren[oldTop] === nextChildren[nextTop] &&
    oldRange.anchor.offset === nextRange.anchor.offset &&
    oldRange.focus.offset === nextRange.focus.offset &&
    sameRelativePath(oldRange.anchor.path, nextRange.anchor.path) &&
    sameRelativePath(oldRange.focus.path, nextRange.focus.path)
  );
};

export const getTextAtPath = (
  children: readonly Descendant[] | undefined,
  path: Path
): string | null => {
  if (!children || path.length === 0) return null;
  let current: readonly Descendant[] = children;

  for (let i = 0; i < path.length; i += 1) {
    const node = current[path[i]];

    if (!node) return null;
    if (i === path.length - 1) {
      return TextApi.isText(node) ? node.text : null;
    }
    if (!ElementApi.isElement(node)) return null;
    current = node.children;
  }

  return null;
};

export const getMinimalTextEditWindow = (
  prevText: string,
  nextText: string
): Readonly<{ delta: number; editStart: number; prevEditEnd: number }> => {
  const minLength = Math.min(prevText.length, nextText.length);
  let editStart = 0;

  while (
    editStart < minLength &&
    prevText.charCodeAt(editStart) === nextText.charCodeAt(editStart)
  ) {
    editStart += 1;
  }
  let prevEditEnd = prevText.length;
  let nextEditEnd = nextText.length;

  while (
    prevEditEnd > editStart &&
    nextEditEnd > editStart &&
    prevText.charCodeAt(prevEditEnd - 1) ===
      nextText.charCodeAt(nextEditEnd - 1)
  ) {
    prevEditEnd -= 1;
    nextEditEnd -= 1;
  }

  return {
    delta: nextText.length - prevText.length,
    editStart,
    prevEditEnd,
  };
};

export const getTextSearchScope = (
  schema: NodeTextRangeView['schema'] | undefined,
  before: readonly Descendant[],
  after: readonly Descendant[]
): Path | null => {
  const path: number[] = [];
  let beforeChildren = before;
  let afterChildren = after;

  while (
    beforeChildren.length === afterChildren.length &&
    !isTextRun(schema, beforeChildren) &&
    !isTextRun(schema, afterChildren)
  ) {
    let slot = -1;

    for (let index = 0; index < afterChildren.length; index += 1) {
      if (beforeChildren[index] === afterChildren[index]) continue;
      if (slot !== -1) return path.length > 0 ? path : null;
      slot = index;
    }
    if (slot === -1) break;

    const beforeChild = beforeChildren[slot];
    const afterChild = afterChildren[slot];

    path.push(slot);
    if (TextApi.isText(beforeChild) || TextApi.isText(afterChild)) return path;

    beforeChildren = beforeChild.children;
    afterChildren = afterChild.children;
  }

  return path.length > 0 ? path : null;
};

const compareOwnerPaths = (a: Path, b: Path): number => {
  const cmp = PathApi.compare(a, b);

  return cmp !== 0 ? cmp : b.length - a.length;
};

export const isRootTextRun = (
  schemaApi: Editor['read']['schema'],
  children: readonly Descendant[]
): boolean => {
  if (children.length === 0) return false;
  const first = children[0];

  return TextApi.isText(first) || schemaApi.isInline(first);
};

const hasOwnContentRoots = (
  schemaApi: Editor['read']['schema'],
  node: Descendant
): boolean => {
  if (!ElementApi.isElement(node)) return false;
  const contentRoots = schemaApi.element(node.type)?.contentRoots;

  return contentRoots !== undefined && Object.keys(contentRoots).length > 0;
};

export const hasContentRootOwner = (
  schemaApi: Editor['read']['schema'],
  node: Descendant
): boolean => {
  if (!ElementApi.isElement(node)) return false;
  if (hasOwnContentRoots(schemaApi, node)) return true;
  for (const child of node.children) {
    if (hasContentRootOwner(schemaApi, child)) return true;
  }

  return false;
};

const sameOwnElementProps = (a: Descendant, b: Descendant): boolean => {
  if (a === b) return true;
  if (!ElementApi.isElement(a) || !ElementApi.isElement(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);

  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (key === 'children') continue;
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }

  return true;
};

export const scopeTouchedOwners = (
  schemaApi: Editor['read']['schema'],
  prevChildren: readonly Descendant[],
  nextChildren: readonly Descendant[],
  scope: Path
): boolean => {
  let prevList = prevChildren;
  let nextList = nextChildren;

  for (let depth = 0; depth < scope.length; depth += 1) {
    const index = scope[depth];
    const prevNode = prevList[index];
    const nextNode = nextList[index];

    if (depth === scope.length - 1) {
      return (
        (prevNode !== undefined && hasContentRootOwner(schemaApi, prevNode)) ||
        (nextNode !== undefined && hasContentRootOwner(schemaApi, nextNode))
      );
    }
    if (
      prevNode !== nextNode &&
      prevNode !== undefined &&
      nextNode !== undefined &&
      (hasOwnContentRoots(schemaApi, prevNode) ||
        hasOwnContentRoots(schemaApi, nextNode)) &&
      !sameOwnElementProps(prevNode, nextNode)
    ) {
      return true;
    }
    if (!ElementApi.isElement(prevNode) || !ElementApi.isElement(nextNode)) {
      return true;
    }
    prevList = prevNode.children;
    nextList = nextNode.children;
  }

  return false;
};

export const isValidRangeInChildren = (
  children: readonly Descendant[],
  range: Range
): boolean => {
  for (const point of [range.anchor, range.focus]) {
    if (point.path.length === 0 || point.offset < 0) return false;
    let current: readonly Descendant[] = children;

    for (let i = 0; i < point.path.length; i += 1) {
      const node = current[point.path[i]];

      if (!node) return false;
      if (i === point.path.length - 1) {
        if (!TextApi.isText(node) || point.offset > node.text.length) {
          return false;
        }
      } else {
        if (!ElementApi.isElement(node)) return false;
        current = node.children;
      }
    }
  }

  return true;
};

export const isRangeContentAndNonVoid = (
  children: readonly Descendant[],
  range: Range,
  isContent: (node: Descendant) => boolean,
  isVoid: (element: Descendant) => boolean
): boolean => {
  const [start, end] = RangeApi.edges(range);
  let sawLeaf = false;

  const walk = (nodes: readonly Descendant[], parentPath: Path): boolean => {
    for (let i = 0; i < nodes.length; i += 1) {
      const path = [...parentPath, i];
      const node = nodes[i];

      if (
        PathApi.isBefore(path, start.path) &&
        !PathApi.isAncestor(path, start.path)
      ) {
        continue;
      }
      if (PathApi.isAfter(path, end.path)) {
        return true;
      }

      if (TextApi.isText(node)) {
        const atStart = PathApi.equals(path, start.path);
        const atEnd = PathApi.equals(path, end.path);
        const touchesText =
          !(atStart && start.offset === node.text.length && !atEnd) &&
          !(atEnd && end.offset === 0 && !atStart);

        if (touchesText) {
          sawLeaf = true;
          if (!isContent(node)) return false;
        }
        continue;
      }

      if (ElementApi.isElement(node)) {
        if (isVoid(node)) return false;
        if (!walk(node.children, path)) return false;
      }
    }

    return true;
  };

  return walk(children, []) && sawLeaf;
};

export const addRootKey = (
  byRoot: Map<RootKey, Set<NodeKey>>,
  root: RootKey,
  key: NodeKey | null
): void => {
  if (!key) return;
  let keys = byRoot.get(root);

  if (!keys) {
    keys = new Set();
    byRoot.set(root, keys);
  }
  keys.add(key);
};

export const resolveOwnerPath = (
  owners: OwnerGraph,
  edge: RootOwnerEdge
): Path => {
  const shifts = owners.shiftsByParent.get(edge.parentRoot);

  if (!shifts || shifts.length === 0) return edge.ownerPath;
  let top = edge.ownerPath[0];

  for (const shift of shifts) {
    if (top >= shift.from) top += shift.delta;
  }

  return top === edge.ownerPath[0]
    ? edge.ownerPath
    : [top, ...edge.ownerPath.slice(1)];
};

export const recordParentShift = (
  owners: OwnerGraph,
  parentRoot: RootKey,
  from: number,
  delta: number
): void => {
  if (delta === 0 || !owners.parentsWithChildren.has(parentRoot)) return;
  let shifts = owners.shiftsByParent.get(parentRoot);

  if (!shifts) {
    shifts = [];
    owners.shiftsByParent.set(parentRoot, shifts);
  }
  const last = shifts.at(-1);

  if (last && last.from === from && last.delta > 0 && delta > 0) {
    last.delta += delta;

    return;
  }
  shifts.push({ delta, from });
  if (shifts.length >= MAX_PENDING_SHIFTS) {
    for (const [childRoot, edge] of owners.edgeByRoot) {
      if (edge.parentRoot !== parentRoot) continue;
      owners.edgeByRoot.set(childRoot, {
        ownerPath: resolveOwnerPath(owners, edge),
        parentRoot,
      });
    }
    shifts.length = 0;
  }
};

type ChainStep = Readonly<{
  ownerPath: Path | null;
  root: RootKey;
}>;

export const buildRootChain = (
  root: RootKey,
  owners: OwnerGraph
): ChainStep[] => {
  const reversed: ChainStep[] = [];
  let current: RootKey = root;
  const seen = new Set<RootKey>([current]);

  while (current !== MAIN_ROOT_KEY) {
    const edge = owners.edgeByRoot.get(current);

    if (!edge || seen.has(edge.parentRoot)) break;
    reversed.push({ ownerPath: resolveOwnerPath(owners, edge), root: current });
    seen.add(edge.parentRoot);
    current = edge.parentRoot;
  }
  reversed.push({ ownerPath: null, root: current });
  reversed.reverse();

  return reversed;
};

export const compareReadingOrderPoint = (
  a: Point,
  b: Point,
  owners: OwnerGraph
): number => {
  const rootA = rootOfPoint(a);
  const rootB = rootOfPoint(b);

  if (rootA === rootB) return PointApi.compare(a, b);

  const chainA = buildRootChain(rootA, owners);
  const chainB = buildRootChain(rootB, owners);
  const topA = chainA[0].root;
  const topB = chainB[0].root;

  if (topA !== topB) {
    if (topA === MAIN_ROOT_KEY) return -1;
    if (topB === MAIN_ROOT_KEY) return 1;

    return (
      (owners.orderIndex.get(topA) ?? Number.MAX_SAFE_INTEGER) -
      (owners.orderIndex.get(topB) ?? Number.MAX_SAFE_INTEGER)
    );
  }

  let depth = 1;

  while (
    depth < chainA.length &&
    depth < chainB.length &&
    chainA[depth].root === chainB[depth].root
  ) {
    depth += 1;
  }

  if (depth === chainA.length) {
    const ownerPathB = chainB[depth].ownerPath;

    if (!ownerPathB) return -1;

    return PathApi.compare(a.path, ownerPathB) <= 0 ||
      PathApi.isAncestor(ownerPathB, a.path)
      ? -1
      : 1;
  }
  if (depth === chainB.length) {
    const ownerPathA = chainA[depth].ownerPath;

    if (!ownerPathA) return 1;

    return PathApi.compare(b.path, ownerPathA) <= 0 ||
      PathApi.isAncestor(ownerPathA, b.path)
      ? 1
      : -1;
  }

  const stepA = chainA[depth];
  const stepB = chainB[depth];

  if (stepA.ownerPath && stepB.ownerPath) {
    const cmp = compareOwnerPaths(stepA.ownerPath, stepB.ownerPath);

    if (cmp !== 0) return cmp;
  }

  return (
    (owners.orderIndex.get(stepA.root) ?? Number.MAX_SAFE_INTEGER) -
    (owners.orderIndex.get(stepB.root) ?? Number.MAX_SAFE_INTEGER)
  );
};

export const sameSegments = (
  a: readonly RootSegment[],
  b: readonly RootSegment[]
): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (seg, i) =>
        seg.root === b[i].root &&
        seg.localStart === b[i].localStart &&
        seg.localEnd === b[i].localEnd &&
        seg.globalStart === b[i].globalStart
    ));

export const buildSegments = (
  byRoot: ReadonlyMap<RootKey, RootSearchCache>,
  activeRoots: ReadonlySet<RootKey>,
  owners: OwnerGraph
): Readonly<{
  byRootSegments: ReadonlyMap<RootKey, readonly RootSegment[]>;
  count: number;
  segments: readonly RootSegment[];
}> => {
  const byRootSegments = new Map<RootKey, RootSegment[]>();
  const segments: RootSegment[] = [];
  let count = 0;

  if (activeRoots.size === 0) {
    return { byRootSegments, count: 0, segments };
  }

  const pushSegment = (root: RootKey, localStart: number, localEnd: number) => {
    if (localEnd <= localStart) return;
    const seg: RootSegment = {
      globalStart: count,
      localEnd,
      localStart,
      root,
    };

    segments.push(seg);
    let list = byRootSegments.get(root);

    if (!list) {
      list = [];
      byRootSegments.set(root, list);
    }
    list.push(seg);
    count += localEnd - localStart;
  };

  if (activeRoots.size === 1 && activeRoots.has(MAIN_ROOT_KEY)) {
    const mainMatches =
      byRoot.get(MAIN_ROOT_KEY)?.matches ?? EMPTY_INDEXED_MATCHES;

    pushSegment(MAIN_ROOT_KEY, 0, mainMatches.length);

    return { byRootSegments, count, segments };
  }

  const childrenByParent = new Map<
    RootKey,
    Array<{ childRoot: RootKey; ownerPath: Path }>
  >();
  const attached = new Set<RootKey>();
  const detachedTops = new Set<RootKey>();

  for (const root of activeRoots) {
    let current: RootKey = root;

    while (current !== MAIN_ROOT_KEY) {
      if (attached.has(current)) break;
      const edge = owners.edgeByRoot.get(current);

      if (!edge) {
        detachedTops.add(current);
        break;
      }
      attached.add(current);
      let list = childrenByParent.get(edge.parentRoot);

      if (!list) {
        list = [];
        childrenByParent.set(edge.parentRoot, list);
      }
      list.push({
        childRoot: current,
        ownerPath: resolveOwnerPath(owners, edge),
      });
      current = edge.parentRoot;
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      const cmp = compareOwnerPaths(a.ownerPath, b.ownerPath);

      if (cmp !== 0) return cmp;

      return (
        (owners.orderIndex.get(a.childRoot) ?? Number.MAX_SAFE_INTEGER) -
        (owners.orderIndex.get(b.childRoot) ?? Number.MAX_SAFE_INTEGER)
      );
    });
  }

  const visited = new Set<RootKey>();
  const visit = (root: RootKey) => {
    if (visited.has(root)) return;
    visited.add(root);
    const rootMatches = byRoot.get(root)?.matches ?? EMPTY_INDEXED_MATCHES;
    const childEntries = childrenByParent.get(root) ?? [];
    let matchCursor = 0;

    for (const { childRoot, ownerPath } of childEntries) {
      if (matchCursor < rootMatches.length) {
        const split = firstNotBefore(
          rootMatches,
          (match) => {
            const matchPath = match.range.anchor.path;

            return (
              PathApi.compare(matchPath, ownerPath) <= 0 ||
              PathApi.isAncestor(ownerPath, matchPath)
            );
          },
          matchCursor
        );

        pushSegment(root, matchCursor, split);
        matchCursor = split;
      }
      visit(childRoot);
    }
    pushSegment(root, matchCursor, rootMatches.length);
  };

  visit(MAIN_ROOT_KEY);
  if (detachedTops.size > 0) {
    const orderedDetached = [...detachedTops].sort(
      (a, b) =>
        (owners.orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
        (owners.orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER)
    );

    for (const root of orderedDetached) visit(root);
  }

  return { byRootSegments, count, segments };
};
