import {
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
} from '../core/draft-selection';
import type {
  Anchor,
  Descendant,
  Editor,
  EditorSchemaIdentity,
  NamedRootKey,
  NodeKey,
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
import type { CompiledQueryInternal, NormalizedSearchOptions } from './query';
import type { IndexedSearchMatch } from './types';

export const EMPTY_INDEXED_MATCHES: readonly IndexedSearchMatch[] =
  Object.freeze([]);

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

type RootOwnerEdge = Readonly<{
  ownerPath: Path;
  parentRoot: RootKey;
}>;

export type OwnerGraph = Readonly<{
  edgeByRoot: Map<RootKey, RootOwnerEdge>;
  order: readonly NamedRootKey[];
  orderIndex: ReadonlyMap<RootKey, number>;
  parentsWithChildren: ReadonlySet<RootKey>;
}>;

export type SearchState = {
  readonly activeRoots: Set<RootKey>;
  readonly byRoot: Map<RootKey, RootSearchCache>;
  readonly byRootSegments: ReadonlyMap<RootKey, readonly RootSegment[]>;
  readonly count: number;
  readonly failed: boolean;
  readonly fromDraft: boolean;
  readonly internal: CompiledQueryInternal | null;
  mergedMatches: readonly IndexedSearchMatch[] | null;
  readonly options: NormalizedSearchOptions;
  readonly owners: OwnerGraph;
  readonly query: string;
  readonly schema: EditorSchemaIdentity;
  readonly segments: readonly RootSegment[];
};

export type ActiveAnchor = Readonly<{
  anchor: Anchor<Range>;
  fallbacks: ReadonlyArray<Anchor<Point>>;
  match: IndexedSearchMatch;
  rootOrder: number | null;
}>;

export const assertNotAborted = (
  signal?: AbortSignal,
  message = 'The search operation was aborted.'
): void => {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException(message, 'AbortError');
};

export const rootOfPoint = (point: Point): RootKey =>
  point.root ?? MAIN_ROOT_KEY;

export const rootOfMatch = (match: IndexedSearchMatch): RootKey =>
  SelectionApi.root(match.range) ?? MAIN_ROOT_KEY;

export const stampRoot = (range: Range, root: RootKey): Range =>
  root === MAIN_ROOT_KEY
    ? range
    : {
        anchor: { ...range.anchor, root },
        focus: { ...range.focus, root },
      };

const compareOwnerPaths = (a: Path, b: Path): number => {
  const cmp = PathApi.compare(a, b);

  return cmp !== 0 ? cmp : b.length - a.length;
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

export const readOwnerGraph = (editor: Editor): OwnerGraph =>
  withTransactionSpecDraftRead(editor, () => {
    const entries = editor.read.roots();
    const edgeByRoot = new Map<RootKey, RootOwnerEdge>();
    const order: NamedRootKey[] = [];
    const orderIndex = new Map<RootKey, number>();

    entries.forEach((entry, index) => {
      order.push(entry.root);
      orderIndex.set(entry.root, index);
      const firstOwner = entry.owners[0];

      if (firstOwner) {
        edgeByRoot.set(entry.root, {
          ownerPath: firstOwner.path,
          parentRoot: firstOwner.root ?? MAIN_ROOT_KEY,
        });
      }
    });

    // Break any cycle deterministically at its lowest orderIndex root.
    const state = new Map<RootKey, 'done' | 'visiting'>();

    for (const startRoot of order) {
      if (state.has(startRoot)) continue;
      const chain: RootKey[] = [];
      const chainIndex = new Map<RootKey, number>();
      let current: RootKey = startRoot;

      while (current !== MAIN_ROOT_KEY) {
        const mark = state.get(current);

        if (mark === 'done') break;
        if (mark === 'visiting') {
          const cycleStart = chainIndex.get(current) ?? 0;
          let canonical = chain[cycleStart];
          let bestOrder = orderIndex.get(canonical) ?? Number.MAX_SAFE_INTEGER;

          for (let i = cycleStart + 1; i < chain.length; i += 1) {
            const candidate = chain[i];
            const candidateOrder =
              orderIndex.get(candidate) ?? Number.MAX_SAFE_INTEGER;

            if (candidateOrder < bestOrder) {
              canonical = candidate;
              bestOrder = candidateOrder;
            }
          }
          edgeByRoot.delete(canonical);
          break;
        }
        state.set(current, 'visiting');
        chainIndex.set(current, chain.length);
        chain.push(current);
        const edge = edgeByRoot.get(current);

        if (!edge) break;
        current = edge.parentRoot;
      }
      for (const node of chain) state.set(node, 'done');
    }

    const parentsWithChildren = new Set<RootKey>();

    for (const edge of edgeByRoot.values()) {
      parentsWithChildren.add(edge.parentRoot);
    }

    return { edgeByRoot, order, orderIndex, parentsWithChildren };
  });

export const shiftOwnerGraphParent = (
  owners: OwnerGraph,
  parentRoot: RootKey,
  from: number,
  delta: number
): void => {
  if (delta === 0 || !owners.parentsWithChildren.has(parentRoot)) return;
  for (const [childRoot, edge] of owners.edgeByRoot) {
    if (edge.parentRoot !== parentRoot || edge.ownerPath[0] < from) continue;
    owners.edgeByRoot.set(childRoot, {
      ownerPath: [edge.ownerPath[0] + delta, ...edge.ownerPath.slice(1)],
      parentRoot,
    });
  }
};

export const collectEditorRootsInReadingOrder = (
  editor: Editor
): readonly RootKey[] => {
  const entries = editor.read.roots();
  const allRootKeys = new Set<RootKey>([MAIN_ROOT_KEY]);

  for (const entry of entries) allRootKeys.add(entry.root);

  const childrenByParent = new Map<
    RootKey,
    Array<Readonly<{ ownerPath: Path; root: NamedRootKey }>>
  >();
  const unowned: NamedRootKey[] = [];

  for (const entry of entries) {
    const owner = entry.owners[0];
    const parent = owner ? (owner.root ?? MAIN_ROOT_KEY) : null;

    if (owner && parent !== null && allRootKeys.has(parent)) {
      const list = childrenByParent.get(parent) ?? [];

      list.push({ ownerPath: owner.path, root: entry.root });
      childrenByParent.set(parent, list);
    } else {
      unowned.push(entry.root);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      const cmp = compareOwnerPaths(a.ownerPath, b.ownerPath);

      return cmp !== 0 ? cmp : a.root < b.root ? -1 : a.root > b.root ? 1 : 0;
    });
  }
  unowned.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const ordered: RootKey[] = [];
  const visited = new Set<RootKey>();
  const visit = (root: RootKey) => {
    if (visited.has(root)) return;
    visited.add(root);
    ordered.push(root);
    for (const child of childrenByParent.get(root) ?? []) visit(child.root);
  };

  visit(MAIN_ROOT_KEY);
  for (const root of unowned) visit(root);
  for (const root of allRootKeys) visit(root);

  return ordered;
};

const buildRootChain = (
  root: RootKey,
  owners: OwnerGraph
): Array<Readonly<{ ownerPath: Path | null; root: RootKey }>> => {
  const reversed: Array<Readonly<{ ownerPath: Path | null; root: RootKey }>> =
    [];
  let current: RootKey = root;
  const seen = new Set<RootKey>([current]);

  while (current !== MAIN_ROOT_KEY) {
    const edge = owners.edgeByRoot.get(current);

    if (!edge || seen.has(edge.parentRoot)) break;
    reversed.push({ ownerPath: edge.ownerPath, root: current });
    seen.add(edge.parentRoot);
    current = edge.parentRoot;
  }
  reversed.push({ ownerPath: null, root: current });

  return reversed.reverse();
};

const compareReadingOrderPoint = (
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

    return !ownerPathB ||
      PathApi.compare(a.path, ownerPathB) <= 0 ||
      PathApi.isAncestor(ownerPathB, a.path)
      ? -1
      : 1;
  }
  if (depth === chainB.length) {
    const ownerPathA = chainA[depth].ownerPath;

    return !ownerPathA ||
      PathApi.compare(b.path, ownerPathA) <= 0 ||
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

  if (activeRoots.size === 0) return { byRootSegments, count: 0, segments };

  const pushSegment = (root: RootKey, localStart: number, localEnd: number) => {
    if (localEnd <= localStart) return;
    const seg: RootSegment = {
      globalStart: count,
      localEnd,
      localStart,
      root,
    };

    segments.push(seg);
    const list = byRootSegments.get(root) ?? [];

    list.push(seg);
    byRootSegments.set(root, list);
    count += localEnd - localStart;
  };

  if (activeRoots.size === 1 && activeRoots.has(MAIN_ROOT_KEY)) {
    pushSegment(
      MAIN_ROOT_KEY,
      0,
      (byRoot.get(MAIN_ROOT_KEY)?.matches ?? EMPTY_INDEXED_MATCHES).length
    );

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
      const list = childrenByParent.get(edge.parentRoot) ?? [];

      list.push({ childRoot: current, ownerPath: edge.ownerPath });
      childrenByParent.set(edge.parentRoot, list);
      current = edge.parentRoot;
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      const cmp = compareOwnerPaths(a.ownerPath, b.ownerPath);

      return cmp !== 0
        ? cmp
        : (owners.orderIndex.get(a.childRoot) ?? Number.MAX_SAFE_INTEGER) -
            (owners.orderIndex.get(b.childRoot) ?? Number.MAX_SAFE_INTEGER);
    });
  }

  const visited = new Set<RootKey>();
  const visit = (root: RootKey) => {
    if (visited.has(root)) return;
    visited.add(root);
    const rootMatches = byRoot.get(root)?.matches ?? EMPTY_INDEXED_MATCHES;
    let matchCursor = 0;

    for (const { childRoot, ownerPath } of childrenByParent.get(root) ?? []) {
      if (matchCursor < rootMatches.length) {
        const split = firstNotBefore(
          rootMatches,
          (match) => {
            const p = match.range.anchor.path;

            return (
              PathApi.compare(p, ownerPath) <= 0 ||
              PathApi.isAncestor(ownerPath, p)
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
    for (const root of [...detachedTops].sort(
      (a, b) =>
        (owners.orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
        (owners.orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER)
    )) {
      visit(root);
    }
  }

  return { byRootSegments, count, segments };
};

export const getMatchEntryAt = (
  search: SearchState | null,
  globalIndex: number
): Readonly<{
  anchorKey: NodeKey | null;
  match: IndexedSearchMatch;
  root: RootKey;
}> | null => {
  if (!search || globalIndex < 0 || globalIndex >= search.count) return null;
  const seg =
    search.segments[
      firstNotBefore(
        search.segments,
        (s) => s.globalStart + (s.localEnd - s.localStart) <= globalIndex
      )
    ];

  if (!seg) return null;
  const cache = search.byRoot.get(seg.root);

  if (!cache) return null;
  const localIndex = seg.localStart + (globalIndex - seg.globalStart);
  const match = cache.matches[localIndex];

  return match
    ? {
        anchorKey: cache.anchorKeys[localIndex] ?? null,
        match,
        root: seg.root,
      }
    : null;
};

export const getGlobalIndexOf = (
  search: SearchState,
  root: RootKey,
  localIndex: number
): number => {
  const list = search.byRootSegments.get(root);

  if (!list || list.length === 0) return -1;
  const seg = list[firstNotBefore(list, (s) => s.localEnd <= localIndex)];

  if (!seg || localIndex < seg.localStart || localIndex >= seg.localEnd) {
    return -1;
  }

  return seg.globalStart + (localIndex - seg.localStart);
};

export const resolveActiveIndex = (
  search: SearchState,
  start: Point,
  mode: 'after-end' | 'after-start'
): number => {
  if (search.count === 0) return -1;
  const startRoot = rootOfPoint(start);
  const isBefore = (match: IndexedSearchMatch): boolean =>
    mode === 'after-start'
      ? rootOfMatch(match) === startRoot
        ? PointApi.compare(RangeApi.start(match.range), start) < 0
        : compareReadingOrderPoint(
            RangeApi.start(match.range),
            start,
            search.owners
          ) < 0
      : rootOfMatch(match) === startRoot
        ? PointApi.compare(RangeApi.end(match.range), start) <= 0
        : compareReadingOrderPoint(
            RangeApi.start(match.range),
            start,
            search.owners
          ) <= 0;

  const segIndex = firstNotBefore(search.segments, (seg) => {
    const last = search.byRoot.get(seg.root)?.matches[seg.localEnd - 1];

    return last !== undefined && isBefore(last);
  });

  if (segIndex === search.segments.length) return 0;
  const seg = search.segments[segIndex];
  const cache = search.byRoot.get(seg.root);

  if (!cache) return 0;

  let low = seg.localStart;
  let high = seg.localEnd;

  while (low < high) {
    const middle = (low + high) >>> 1;

    if (isBefore(cache.matches[middle])) low = middle + 1;
    else high = middle;
  }
  const globalIndex = seg.globalStart + (low - seg.localStart);

  return globalIndex >= search.count ? 0 : globalIndex;
};

export const resolveDeletedUnownedIndex = (
  search: SearchState,
  previousOrder: number
): number => {
  if (search.count === 0) return -1;
  for (const seg of search.segments) {
    const top = buildRootChain(seg.root, search.owners)[0].root;

    if (top === MAIN_ROOT_KEY) continue;
    const order = search.owners.orderIndex.get(top);

    if (order !== undefined && order >= previousOrder) return seg.globalStart;
  }

  return 0;
};

export const materializeMatches = (
  search: SearchState | null
): readonly IndexedSearchMatch[] => {
  if (!search || search.failed || search.count === 0) {
    return EMPTY_INDEXED_MATCHES;
  }
  if (search.mergedMatches) return search.mergedMatches;
  if (search.segments.length === 1) {
    const [only] = search.segments;
    const rootMatches =
      search.byRoot.get(only.root)?.matches ?? EMPTY_INDEXED_MATCHES;

    if (only.localStart === 0 && only.localEnd === rootMatches.length) {
      search.mergedMatches = rootMatches;

      return rootMatches;
    }
  }
  const out: IndexedSearchMatch[] = [];

  for (const seg of search.segments) {
    const rootMatches = search.byRoot.get(seg.root)?.matches;

    if (!rootMatches) continue;
    for (let i = seg.localStart; i < seg.localEnd; i += 1) {
      out.push(rootMatches[i]);
    }
  }
  search.mergedMatches = Object.freeze(out);

  return search.mergedMatches;
};

export const createActiveAnchor = (
  editor: Editor,
  match: IndexedSearchMatch,
  owners: OwnerGraph | undefined
): ActiveAnchor => {
  const matchRoot = rootOfMatch(match);
  const primary = withEditorUpdateRootScope(editor, matchRoot, () =>
    editor.anchor(match.range, { association: 'inward', deletion: 'nearest' })
  );
  const fallbacks: Array<Anchor<Point>> = [];

  if (owners && matchRoot !== MAIN_ROOT_KEY) {
    let current: RootKey = matchRoot;
    const seen = new Set<RootKey>([current]);

    while (current !== MAIN_ROOT_KEY) {
      const edge = owners.edgeByRoot.get(current);

      if (!edge || seen.has(edge.parentRoot)) break;
      const ownerPoint = withTransactionSpecDraftRead(editor, () => {
        const parentChildren =
          edge.parentRoot === MAIN_ROOT_KEY
            ? editor.read.children()
            : editor.read.root(edge.parentRoot);

        if (edge.ownerPath.length === 0) return null;
        let nodes: readonly Descendant[] = parentChildren;
        let node: Descendant | undefined;

        for (const index of edge.ownerPath) {
          node = nodes[index];
          if (!node) return null;
          if (ElementApi.isElement(node)) nodes = node.children;
        }
        const textPath = [...edge.ownerPath];

        while (node && ElementApi.isElement(node)) {
          if (node.children.length === 0) return null;
          textPath.push(0);
          node = node.children[0];
        }
        if (!node || !TextApi.isText(node)) return null;

        return edge.parentRoot === MAIN_ROOT_KEY
          ? { offset: 0, path: textPath }
          : { offset: 0, path: textPath, root: edge.parentRoot };
      });

      if (ownerPoint) {
        fallbacks.push(
          withEditorUpdateRootScope(editor, edge.parentRoot, () =>
            editor.anchor(ownerPoint, {
              association: 'forward',
              deletion: 'nearest',
            })
          )
        );
      }
      seen.add(edge.parentRoot);
      current = edge.parentRoot;
    }
  }

  return {
    anchor: primary,
    fallbacks,
    match,
    rootOrder:
      owners && matchRoot !== MAIN_ROOT_KEY && !owners.edgeByRoot.has(matchRoot)
        ? (owners.orderIndex.get(matchRoot) ?? null)
        : null,
  };
};

export const resolveActiveAnchorStart = (
  anchored: ActiveAnchor | null
): Point | null => {
  if (!anchored) return null;
  const primaryRange = anchored.anchor.resolve();

  if (primaryRange) return RangeApi.start(primaryRange);
  for (const fallback of anchored.fallbacks) {
    const point = fallback.resolve();

    if (point) return point;
  }

  return null;
};
