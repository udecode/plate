import { withTransactionSpecDraftRead } from '../core/draft-selection';
import type {
  Descendant,
  Editor,
  EditorCommit,
  NodeKey,
  NodeTextRangeView,
  Path,
  Point,
  Range,
  RootKey,
} from '../index';
import { ElementApi, NodeApi, PathApi, RangeApi, TextApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { isTextRun } from '../internal/text-run';
import { type CompiledQueryInternal, execQueryInRun } from './query';
import {
  buildSegments,
  EMPTY_INDEXED_MATCHES,
  firstNotBefore,
  readOwnerGraph,
  type RootSearchCache,
  sameSegments,
  type SearchState,
  shiftOwnerGraphParent,
  stampRoot,
} from './root-order';
import type { IndexedSearchMatch } from './types';

const MAX_WINDOW_BLOCKS = 16;

export type FoundRanges = Readonly<{
  keys: ReadonlyArray<NodeKey | null>;
  ranges: readonly Range[];
}>;

const freezePoint = (point: Point): Point =>
  Object.freeze({
    offset: point.offset,
    path: Object.freeze([...point.path]),
    ...(point.root !== undefined ? { root: point.root } : {}),
  });

export const freezeMatch = (id: string, range: Range): IndexedSearchMatch =>
  Object.freeze({
    id,
    range: Object.freeze({
      anchor: freezePoint(range.anchor),
      focus: freezePoint(range.focus),
    }),
  });

export const sameMatch = (
  a: IndexedSearchMatch | undefined,
  b: IndexedSearchMatch | undefined
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.id === b.id &&
    RangeApi.equals(a.range, b.range));

const shiftMatchTop = (
  match: IndexedSearchMatch,
  delta: number
): IndexedSearchMatch =>
  delta === 0
    ? match
    : freezeMatch(match.id, {
        anchor: {
          ...match.range.anchor,
          path: [
            match.range.anchor.path[0] + delta,
            ...match.range.anchor.path.slice(1),
          ],
        },
        focus: {
          ...match.range.focus,
          path: [
            match.range.focus.path[0] + delta,
            ...match.range.focus.path.slice(1),
          ],
        },
      });

export const addRootKey = (
  byRoot: Map<RootKey, Set<NodeKey>>,
  root: RootKey,
  key: NodeKey | null
): void => {
  if (!key) return;
  const keys = byRoot.get(root) ?? new Set<NodeKey>();

  keys.add(key);
  byRoot.set(root, keys);
};

export const markCacheKeys = (
  byRoot: Map<RootKey, Set<NodeKey>>,
  root: RootKey,
  cache: RootSearchCache | undefined
): boolean => {
  if (!cache || cache.matches.length === 0) return false;
  for (const key of cache.anchorKeys) addRootKey(byRoot, root, key);

  return true;
};

const sameRelativePath = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((v, i) => i === 0 || v === b[i]);

const sameSingleLeafOffsets = (a: Range, b: Range): boolean =>
  a.anchor.offset === b.anchor.offset &&
  a.focus.offset === b.focus.offset &&
  PathApi.equals(a.anchor.path, a.focus.path) &&
  PathApi.equals(b.anchor.path, b.focus.path);

const isPureTopShiftOfUnchangedBlock = (
  prevChildren: readonly Descendant[] | undefined,
  nextChildren: readonly Descendant[],
  oldRange: Range,
  nextRange: Range
): boolean => {
  if (!prevChildren) return false;
  const oldTop = oldRange.anchor.path[0];
  const nextTop = nextRange.anchor.path[0];

  return (
    oldTop !== undefined &&
    nextTop !== undefined &&
    oldTop === oldRange.focus.path[0] &&
    nextTop === nextRange.focus.path[0] &&
    prevChildren[oldTop] === nextChildren[nextTop] &&
    oldRange.anchor.offset === nextRange.anchor.offset &&
    oldRange.focus.offset === nextRange.focus.offset &&
    sameRelativePath(oldRange.anchor.path, nextRange.anchor.path) &&
    sameRelativePath(oldRange.focus.path, nextRange.focus.path)
  );
};

const getTextAtPath = (
  children: readonly Descendant[] | undefined,
  path: Path
): string | null => {
  if (!children || path.length === 0) return null;
  let current: readonly Descendant[] = children;

  for (let i = 0; i < path.length; i += 1) {
    const node = current[path[i]];

    if (!node) return null;
    if (i === path.length - 1) return TextApi.isText(node) ? node.text : null;
    if (!ElementApi.isElement(node)) return null;
    current = node.children;
  }

  return null;
};

const getMinimalTextEditWindow = (prevText: string, nextText: string) => {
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

  return { delta: nextText.length - prevText.length, editStart, prevEditEnd };
};

const isRootTextRun = (
  schemaApi: Editor['read']['schema'],
  children: readonly Descendant[]
): boolean =>
  children.length > 0 &&
  (TextApi.isText(children[0]) || schemaApi.isInline(children[0]));

const hasOwnContentRoots = (
  schemaApi: Editor['read']['schema'],
  node: Descendant
): boolean => {
  if (!ElementApi.isElement(node)) return false;
  const contentRoots = schemaApi.element(node.type)?.contentRoots;

  return contentRoots !== undefined && Object.keys(contentRoots).length > 0;
};

const hasContentRootOwner = (
  schemaApi: Editor['read']['schema'],
  node: Descendant
): boolean =>
  ElementApi.isElement(node) &&
  (hasOwnContentRoots(schemaApi, node) ||
    node.children.some((child) => hasContentRootOwner(schemaApi, child)));

const sameOwnElementProps = (a: Descendant, b: Descendant): boolean => {
  if (a === b) return true;
  if (!ElementApi.isElement(a) || !ElementApi.isElement(b)) return false;
  const aKeys = Object.keys(a);

  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every(
      (key) =>
        key === 'children' || (Object.hasOwn(b, key) && a[key] === b[key])
    )
  );
};

const getTextSearchScope = (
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

    for (let i = 0; i < afterChildren.length; i += 1) {
      if (beforeChildren[i] === afterChildren[i]) continue;
      if (slot !== -1) return path.length > 0 ? path : null;
      slot = i;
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

const scopeTouchedOwners = (
  schemaApi: Editor['read']['schema'],
  prevChildren: readonly Descendant[],
  nextChildren: readonly Descendant[],
  scope: Path
): boolean => {
  let prevList = prevChildren;
  let nextList = nextChildren;

  for (let depth = 0; depth < scope.length; depth += 1) {
    const prevNode = prevList[scope[depth]];
    const nextNode = nextList[scope[depth]];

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

export const findRangesViaNodeApi = (
  view: NodeTextRangeView,
  compiled: CompiledQueryInternal,
  at?: Path
): readonly Range[] =>
  compiled.isEmpty
    ? []
    : NodeApi.findTextRanges(
        view,
        (text) => execQueryInRun(compiled, text, Number.POSITIVE_INFINITY),
        { at, caseSensitive: compiled.options.caseSensitive }
      );

export const findMatchesInChildren = (
  editor: Editor,
  root: RootKey,
  children: readonly Descendant[],
  compiled: CompiledQueryInternal,
  at?: Path
): FoundRanges =>
  withTransactionSpecDraftRead(editor, () => {
    const ranges = findRangesViaNodeApi(
      {
        children: () => children,
        nodes: editor.read.nodes,
        schema: editor.read.schema,
      },
      compiled,
      at
    );

    return ranges.length === 0
      ? { keys: [], ranges }
      : {
          keys: ranges.map((range) =>
            editor.key(
              root === MAIN_ROOT_KEY
                ? range.anchor.path
                : { offset: 0, path: range.anchor.path, root }
            )
          ),
          ranges,
        };
  });

const pushMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key) ?? [];

  list.push(value);
  map.set(key, list);
};

export const reconcileMatches = (
  root: RootKey,
  found: FoundRanges,
  previous: readonly IndexedSearchMatch[],
  previousKeys: ReadonlyArray<NodeKey | null>,
  prevChildren: readonly Descendant[] | undefined,
  nextChildren: readonly Descendant[],
  changedKeys: Map<RootKey, Set<NodeKey>>,
  allocMatchId: (key: NodeKey | null) => string
): Readonly<{
  anchorKeys: ReadonlyArray<NodeKey | null>;
  changed: boolean;
  matches: readonly IndexedSearchMatch[];
}> => {
  const prevByKey = new Map<
    NodeKey | null,
    Array<Readonly<{ index: number; match: IndexedSearchMatch }>>
  >();
  const nextByKey = new Map<
    NodeKey | null,
    Array<Readonly<{ index: number; range: Range }>>
  >();

  for (let i = 0; i < previous.length; i += 1) {
    pushMapList(prevByKey, previousKeys[i] ?? null, {
      index: i,
      match: previous[i],
    });
  }
  for (let i = 0; i < found.ranges.length; i += 1) {
    pushMapList(nextByKey, found.keys[i] ?? null, {
      index: i,
      range: stampRoot(found.ranges[i], root),
    });
  }

  const result: IndexedSearchMatch[] = new Array(found.ranges.length);
  let reusedAll = found.ranges.length === previous.length;

  for (const [key, nextGroup] of nextByKey) {
    const prevGroup = prevByKey.get(key);

    prevByKey.delete(key);

    if (!prevGroup || prevGroup.length === 0) {
      reusedAll = false;
      addRootKey(changedKeys, root, key);
      for (const item of nextGroup) {
        result[item.index] = freezeMatch(allocMatchId(key), item.range);
      }
      continue;
    }

    const usedPrev = new Set<number>();
    const matchedPrevForNext = new Map<number, IndexedSearchMatch>();
    const allSingleLeaf =
      key !== null &&
      prevGroup.every((p) =>
        PathApi.equals(p.match.range.anchor.path, p.match.range.focus.path)
      ) &&
      nextGroup.every((n) =>
        PathApi.equals(n.range.anchor.path, n.range.focus.path)
      );

    if (allSingleLeaf) {
      const prevText = getTextAtPath(
        prevChildren,
        prevGroup[0].match.range.anchor.path
      );
      const nextText = getTextAtPath(
        nextChildren,
        nextGroup[0].range.anchor.path
      );

      if (prevText !== null && nextText !== null) {
        const { delta, editStart, prevEditEnd } = getMinimalTextEditWindow(
          prevText,
          nextText
        );
        const prevByOffset = new Map<string, number>();

        for (let i = 0; i < prevGroup.length; i += 1) {
          const r = prevGroup[i].match.range;

          if (r.focus.offset <= editStart) {
            prevByOffset.set(`${r.anchor.offset}:${r.focus.offset}`, i);
          } else if (r.anchor.offset >= prevEditEnd) {
            prevByOffset.set(
              `${r.anchor.offset + delta}:${r.focus.offset + delta}`,
              i
            );
          }
        }
        for (const item of nextGroup) {
          const prevIdx = prevByOffset.get(
            `${item.range.anchor.offset}:${item.range.focus.offset}`
          );

          if (prevIdx !== undefined && !usedPrev.has(prevIdx)) {
            usedPrev.add(prevIdx);
            matchedPrevForNext.set(item.index, prevGroup[prevIdx].match);
          }
        }
      }
    }

    for (const item of nextGroup) {
      if (matchedPrevForNext.has(item.index)) continue;
      for (let i = 0; i < prevGroup.length; i += 1) {
        if (usedPrev.has(i)) continue;
        const oldMatch = prevGroup[i].match;

        if (
          RangeApi.equals(oldMatch.range, item.range) ||
          isPureTopShiftOfUnchangedBlock(
            prevChildren,
            nextChildren,
            oldMatch.range,
            item.range
          )
        ) {
          usedPrev.add(i);
          matchedPrevForNext.set(item.index, oldMatch);
          break;
        }
      }
    }

    let groupPaintChanged = usedPrev.size !== prevGroup.length;

    for (const item of nextGroup) {
      const old = matchedPrevForNext.get(item.index);

      if (old && RangeApi.equals(old.range, item.range)) {
        if (old !== previous[item.index]) reusedAll = false;
        if (
          !PathApi.equals(item.range.anchor.path, item.range.focus.path) &&
          (!prevChildren ||
            prevChildren[old.range.anchor.path[0]] !==
              nextChildren[item.range.anchor.path[0]])
        ) {
          groupPaintChanged = true;
        }
        result[item.index] = old;
        continue;
      }
      reusedAll = false;
      if (old) {
        if (
          !sameSingleLeafOffsets(old.range, item.range) &&
          !isPureTopShiftOfUnchangedBlock(
            prevChildren,
            nextChildren,
            old.range,
            item.range
          )
        ) {
          groupPaintChanged = true;
        }
        result[item.index] = freezeMatch(old.id, item.range);
      } else {
        groupPaintChanged = true;
        result[item.index] = freezeMatch(allocMatchId(key), item.range);
      }
    }

    if (groupPaintChanged) addRootKey(changedKeys, root, key);
  }

  for (const [removedKey, removedGroup] of prevByKey) {
    if (removedGroup.length > 0) {
      reusedAll = false;
      addRootKey(changedKeys, root, removedKey);
    }
  }

  return reusedAll
    ? { anchorKeys: previousKeys, changed: false, matches: previous }
    : {
        anchorKeys: found.keys,
        changed: true,
        matches: Object.freeze(result),
      };
};

const computeChangedSlice = (
  prevChildren: readonly Descendant[],
  nextChildren: readonly Descendant[],
  hintRange: readonly [number, number] | null
) => {
  let prefix = 0;
  let prevEnd = prevChildren.length;
  let nextEnd = nextChildren.length;

  if (hintRange) {
    const [rawStart, rawEnd] = hintRange;
    const hNextEnd = rawEnd + 1;
    const hPrevEnd = hNextEnd - (nextChildren.length - prevChildren.length);

    if (
      rawStart >= 0 &&
      hPrevEnd >= rawStart &&
      hPrevEnd <= prevChildren.length &&
      hNextEnd <= nextChildren.length
    ) {
      prefix = rawStart;
      prevEnd = hPrevEnd;
      nextEnd = hNextEnd;
      while (
        prefix > 0 &&
        prevChildren[prefix - 1] !== nextChildren[prefix - 1]
      ) {
        prefix -= 1;
      }
      while (
        prevEnd < prevChildren.length &&
        nextEnd < nextChildren.length &&
        prevChildren[prevEnd] !== nextChildren[nextEnd]
      ) {
        prevEnd += 1;
        nextEnd += 1;
      }
    }
  }

  while (
    prefix < prevEnd &&
    prefix < nextEnd &&
    prevChildren[prefix] === nextChildren[prefix]
  ) {
    prefix += 1;
  }
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevChildren[prevEnd - 1] === nextChildren[nextEnd - 1]
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  return { nextEnd, prefix, prevEnd };
};

const sliceTouchedOwners = (
  schemaApi: Editor['read']['schema'],
  prevChildren: readonly Descendant[],
  nextChildren: readonly Descendant[],
  prefix: number,
  prevEnd: number,
  nextEnd: number
): boolean => {
  for (let i = prefix; i < prevEnd; i += 1) {
    if (hasContentRootOwner(schemaApi, prevChildren[i])) return true;
  }
  for (let i = prefix; i < nextEnd; i += 1) {
    if (hasContentRootOwner(schemaApi, nextChildren[i])) return true;
  }

  return false;
};

const spliceScopedMatches = (
  root: RootKey,
  prevCache: RootSearchCache,
  found: FoundRanges,
  matchStart: number,
  matchEnd: number,
  delta: number,
  nextChildren: readonly Descendant[],
  changedKeys: Map<RootKey, Set<NodeKey>>,
  allocMatchId: (key: NodeKey | null) => string
): Readonly<{ cache: RootSearchCache; matchesChanged: boolean }> | null => {
  const before = prevCache.matches.slice(matchStart, matchEnd);
  const beforeKeys = prevCache.anchorKeys.slice(matchStart, matchEnd);

  if (found.keys.includes(null) || beforeKeys.includes(null)) return null;

  const scoped = reconcileMatches(
    root,
    found,
    before,
    beforeKeys,
    prevCache.children,
    nextChildren,
    changedKeys,
    allocMatchId
  );
  const tail =
    delta === 0
      ? prevCache.matches.slice(matchEnd)
      : prevCache.matches
          .slice(matchEnd)
          .map((match) => shiftMatchTop(match, delta));
  const matchesChanged =
    scoped.changed || (delta !== 0 && matchEnd < prevCache.matches.length);

  return {
    cache: {
      anchorKeys: matchesChanged
        ? [
            ...prevCache.anchorKeys.slice(0, matchStart),
            ...scoped.anchorKeys,
            ...prevCache.anchorKeys.slice(matchEnd),
          ]
        : prevCache.anchorKeys,
      children: nextChildren,
      matches: matchesChanged
        ? Object.freeze([
            ...prevCache.matches.slice(0, matchStart),
            ...scoped.matches,
            ...tail,
          ])
        : prevCache.matches,
    },
    matchesChanged,
  };
};

const updateRootSearchCache = (
  editor: Editor,
  root: RootKey,
  prevCache: RootSearchCache | undefined,
  nextChildren: readonly Descendant[],
  compiled: CompiledQueryInternal,
  changedKeys: Map<RootKey, Set<NodeKey>>,
  hintRange: readonly [number, number] | null,
  allocMatchId: (key: NodeKey | null) => string
): Readonly<{
  cache: RootSearchCache;
  matchesChanged: boolean;
  shift: Readonly<{ delta: number; from: number }> | null;
  touchedOwners: boolean;
}> | null => {
  let fallbackTouchedOwners = true;
  let fallbackShift: Readonly<{ delta: number; from: number }> | null = null;

  if (prevCache) {
    const prevChildren = prevCache.children;
    const textRunRoot =
      isRootTextRun(editor.read.schema, prevChildren) ||
      isRootTextRun(editor.read.schema, nextChildren);
    const { nextEnd, prefix, prevEnd } = computeChangedSlice(
      prevChildren,
      nextChildren,
      hintRange
    );

    if (!textRunRoot && prevEnd === prefix + 1 && nextEnd === prefix + 1) {
      const subScope = getTextSearchScope(
        editor.read.schema,
        [prevChildren[prefix]],
        [nextChildren[prefix]]
      );
      const scope = subScope ? [prefix, ...subScope.slice(1)] : null;

      if (scope) {
        let found: FoundRanges;

        try {
          found = findMatchesInChildren(
            editor,
            root,
            nextChildren,
            compiled,
            scope
          );
        } catch {
          return null;
        }
        const spliced = spliceScopedMatches(
          root,
          prevCache,
          found,
          firstNotBefore(prevCache.matches, (m) =>
            PathApi.isBefore(m.range.anchor.path, scope)
          ),
          firstNotBefore(
            prevCache.matches,
            (m) => !PathApi.isAfter(m.range.anchor.path, scope)
          ),
          0,
          nextChildren,
          changedKeys,
          allocMatchId
        );

        if (spliced) {
          return {
            ...spliced,
            shift: null,
            touchedOwners: scopeTouchedOwners(
              editor.read.schema,
              prevChildren,
              nextChildren,
              scope
            ),
          };
        }
      }
    }

    const touchedOwners = sliceTouchedOwners(
      editor.read.schema,
      prevChildren,
      nextChildren,
      prefix,
      prevEnd,
      nextEnd
    );
    const delta = nextChildren.length - prevChildren.length;
    const shift =
      !touchedOwners && delta !== 0 ? { delta, from: prevEnd } : null;
    const windowSize = nextEnd - prefix;

    if (
      !textRunRoot &&
      windowSize <= MAX_WINDOW_BLOCKS &&
      (nextChildren.length === 0 || windowSize * 2 <= nextChildren.length)
    ) {
      const windowRanges: Range[] = [];
      const windowKeys: Array<NodeKey | null> = [];
      let windowFailed = false;

      for (let blockIndex = prefix; blockIndex < nextEnd; blockIndex += 1) {
        try {
          const found = findMatchesInChildren(
            editor,
            root,
            nextChildren,
            compiled,
            [blockIndex]
          );

          windowRanges.push(...found.ranges);
          windowKeys.push(...found.keys);
        } catch {
          windowFailed = true;
          break;
        }
      }

      if (!windowFailed) {
        const spliced = spliceScopedMatches(
          root,
          prevCache,
          { keys: windowKeys, ranges: windowRanges },
          firstNotBefore(
            prevCache.matches,
            (m) => m.range.anchor.path[0] < prefix
          ),
          firstNotBefore(
            prevCache.matches,
            (m) => m.range.anchor.path[0] < prevEnd
          ),
          delta,
          nextChildren,
          changedKeys,
          allocMatchId
        );

        if (spliced) return { ...spliced, shift, touchedOwners };
      }
    }

    fallbackTouchedOwners = touchedOwners;
    fallbackShift = shift;
  }

  let found: FoundRanges;

  try {
    found = findMatchesInChildren(editor, root, nextChildren, compiled);
  } catch {
    return null;
  }
  const nextRoot = reconcileMatches(
    root,
    found,
    prevCache?.matches ?? EMPTY_INDEXED_MATCHES,
    prevCache?.anchorKeys ?? [],
    prevCache?.children,
    nextChildren,
    changedKeys,
    allocMatchId
  );

  return {
    cache: {
      anchorKeys: nextRoot.anchorKeys,
      children: nextChildren,
      matches: nextRoot.matches,
    },
    matchesChanged: nextRoot.changed,
    shift: fallbackShift,
    touchedOwners: fallbackTouchedOwners,
  };
};

export const applyIncrementalCommit = (
  editor: Editor,
  current: SearchState,
  commit: EditorCommit,
  readDraftChildren: (root: RootKey) => readonly Descendant[],
  allocMatchId: (key: NodeKey | null) => string
):
  | Readonly<{
      changedKeys: Map<RootKey, Set<NodeKey>>;
      matchesChanged: boolean;
      nextState: SearchState;
    }>
  | 'fallback'
  | 'noop' => {
  if (!current.internal || current.internal.isEmpty) return 'fallback';

  const changedRangeCount = new Map<RootKey, number>();

  commit.changes.iterChangedRanges((root) => {
    const key = root ?? MAIN_ROOT_KEY;

    changedRangeCount.set(key, (changedRangeCount.get(key) ?? 0) + 1);
  });
  const changedRoots = new Set<RootKey>([
    ...changedRangeCount.keys(),
    ...commit.changes.createRoots,
    ...commit.changes.deleteRoots,
  ]);

  if (changedRoots.size === 0) return 'noop';

  const byRoot = new Map(current.byRoot);
  const activeRoots = new Set(current.activeRoots);
  const pendingShifts: Array<
    readonly [RootKey, Readonly<{ delta: number; from: number }>]
  > = [];
  const changedKeys = new Map<RootKey, Set<NodeKey>>();
  let anyMatchesChanged = false;
  let needsOwnerRefresh =
    commit.changes.createRoots.size > 0 || commit.changes.deleteRoots.size > 0;

  for (const root of changedRoots) {
    if (root !== MAIN_ROOT_KEY && commit.changes.deleteRoots.has(root)) {
      const prev = current.byRoot.get(root);

      if (prev) {
        if (markCacheKeys(changedKeys, root, prev)) anyMatchesChanged = true;
        byRoot.delete(root);
        activeRoots.delete(root);
      }
      continue;
    }

    const prevCache = current.byRoot.get(root);
    const nextChildren = readDraftChildren(root);

    if (prevCache && nextChildren === prevCache.children) continue;

    const topRanges =
      prevCache &&
      (root !== MAIN_ROOT_KEY ||
        commit.before.children === prevCache.children) &&
      changedRangeCount.get(root) === 1
        ? commit.changed.topLevelRanges(
            root === MAIN_ROOT_KEY ? undefined : root
          )
        : null;
    const updated = updateRootSearchCache(
      editor,
      root,
      prevCache,
      nextChildren,
      current.internal,
      changedKeys,
      topRanges && topRanges.length === 1 ? topRanges[0] : null,
      allocMatchId
    );

    if (!updated) return 'fallback';
    byRoot.set(root, updated.cache);
    if (updated.cache.matches.length > 0) activeRoots.add(root);
    else activeRoots.delete(root);
    if (updated.shift) pendingShifts.push([root, updated.shift]);
    if (updated.matchesChanged) anyMatchesChanged = true;
    if (updated.touchedOwners) needsOwnerRefresh = true;
  }

  const nextOwners = needsOwnerRefresh
    ? readOwnerGraph(editor)
    : current.owners;

  if (!needsOwnerRefresh) {
    for (const [parentRoot, shift] of pendingShifts) {
      shiftOwnerGraphParent(nextOwners, parentRoot, shift.from, shift.delta);
    }
  }
  const built =
    !anyMatchesChanged && !needsOwnerRefresh
      ? {
          byRootSegments: current.byRootSegments,
          count: current.count,
          segments: current.segments,
        }
      : buildSegments(byRoot, activeRoots, nextOwners);
  const matchesChanged =
    anyMatchesChanged || !sameSegments(current.segments, built.segments);

  return {
    changedKeys,
    matchesChanged,
    nextState: {
      ...current,
      activeRoots,
      byRoot,
      byRootSegments: built.byRootSegments,
      count: built.count,
      fromDraft: false,
      mergedMatches: matchesChanged ? null : current.mergedMatches,
      owners: nextOwners,
      segments: built.segments,
    },
  };
};
