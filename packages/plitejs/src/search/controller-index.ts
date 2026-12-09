import { getActiveEditorTransaction } from '../core/public-state';
import type { Descendant, NodeKey, Point, Range, RootKey } from '../index';
import { PathApi, RangeApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  addRootKey,
  buildSegments,
  EMPTY_INDEXED_MATCHES,
  firstNotBefore,
  getTextSearchScope,
  hasContentRootOwner,
  isRootTextRun,
  isValidRangeInChildren,
  MAX_WINDOW_BLOCKS,
  type OwnerGraph,
  rootOfMatch,
  type RootSearchCache,
  type RootSegment,
  sameMatch,
  sameSegments,
  scopeTouchedOwners,
  shiftMatchTop,
} from './controller-helpers';
import type { ControllerMatcher } from './controller-match';
import {
  type CompiledFindRunner,
  type ControllerRuntime,
  type FoundRanges,
  getMatchEntryAt,
  resolveActiveIndex,
  resolveDeletedUnownedIndex,
  type SearchState,
} from './controller-state';
import {
  type CompiledQueryInternal,
  compileSearchQuery,
  getCompiledQueryInternal,
  type NormalizedSearchOptions,
  sameSearchOptions,
  toFindTextRangesQuery,
} from './query';

export const createControllerIndexer = (
  rt: ControllerRuntime,
  matcher: ControllerMatcher
) => {
  const settle = (
    next: SearchState,
    {
      changedKeys,
      error,
      followActive,
      matchesChanged,
      replaceAfterPoint,
    }: Readonly<{
      changedKeys: Map<RootKey, Set<NodeKey>>;
      error: Error | null;
      followActive: boolean;
      matchesChanged: boolean;
      replaceAfterPoint: Point | null;
    }>
  ) => {
    const previousSearch = rt.search;
    const previousActiveEntry = getMatchEntryAt(
      previousSearch,
      rt.currentActiveIndex
    );
    const previousActiveIndex = rt.currentActiveIndex;
    const previousError = rt.currentError;
    const previousOwners = previousSearch?.owners;
    const stored = previousActiveEntry?.match;

    const activeAnchor =
      next.count > 0 &&
      followActive &&
      rt.anchored !== null &&
      sameMatch(stored, rt.anchored.match)
        ? rt.anchored
        : null;
    const primaryRange = activeAnchor ? activeAnchor.anchor.resolve() : null;
    const activeStart =
      replaceAfterPoint ??
      (primaryRange !== null
        ? RangeApi.start(primaryRange)
        : activeAnchor
          ? matcher.resolveActiveStart()
          : null);

    const hadActiveForeign =
      followActive && rt.foreign.state().activeForeignIndex >= 0;

    let nextActiveIndex = -1;

    if (hadActiveForeign) {
      nextActiveIndex = -1;
    } else if (replaceAfterPoint !== null) {
      nextActiveIndex =
        next.count > 0
          ? resolveActiveIndex(next, replaceAfterPoint, 'after-start')
          : -1;
    } else if (
      !matchesChanged &&
      primaryRange !== null &&
      stored !== undefined &&
      RangeApi.equals(primaryRange, stored.range) &&
      previousActiveIndex >= 0 &&
      previousActiveIndex < next.count
    ) {
      nextActiveIndex = previousActiveIndex;
    } else if (activeStart) {
      nextActiveIndex = resolveActiveIndex(next, activeStart, 'after-end');
    } else if (activeAnchor && activeAnchor.rootOrder !== null) {
      nextActiveIndex = resolveDeletedUnownedIndex(
        next,
        activeAnchor.rootOrder
      );
    } else if (next.count > 0) {
      nextActiveIndex = followActive
        ? Math.max(0, previousActiveIndex) % next.count
        : 0;
    }

    if (nextActiveIndex >= 0) {
      rt.foreign.setActiveForeignIndex(-1);
    } else if (
      followActive &&
      next.count === 0 &&
      rt.foreign.matches().length > 0 &&
      rt.foreign.state().activeForeignIndex === -1
    ) {
      rt.foreign.setActiveForeignIndex(0);
    }

    const activeEntry = getMatchEntryAt(next, nextActiveIndex);
    const active = activeEntry?.match;

    rt.search = next;
    rt.currentActiveIndex = nextActiveIndex;
    rt.currentError = error;

    const ownerGraphChanged =
      active !== undefined &&
      rootOfMatch(active) !== MAIN_ROOT_KEY &&
      next.owners !== previousOwners;

    if (
      !sameMatch(active, rt.anchored?.match) ||
      ownerGraphChanged ||
      (primaryRange && active && !RangeApi.equals(primaryRange, active.range))
    ) {
      matcher.anchorTo(active, next.owners);
    }

    const queryOrOptionsChanged =
      !previousSearch ||
      next.query !== previousSearch.query ||
      !sameSearchOptions(next.options, previousSearch.options);

    if (
      followActive &&
      !matchesChanged &&
      !queryOrOptionsChanged &&
      error === previousError &&
      nextActiveIndex === previousActiveIndex
    ) {
      rt.notifySnapshotIfChanged();
      if (changedKeys.size > 0) rt.refreshRoots(changedKeys);

      return;
    }

    if (matchesChanged) {
      rt.currentVersion += 1;
    }

    if (
      active?.id !== stored?.id ||
      (active && stored && rootOfMatch(active) !== rootOfMatch(stored))
    ) {
      if (previousActiveEntry) {
        addRootKey(
          changedKeys,
          previousActiveEntry.root,
          previousActiveEntry.anchorKey
        );
      }
      if (activeEntry) {
        addRootKey(changedKeys, activeEntry.root, activeEntry.anchorKey);
      }
    }

    rt.notifySnapshotIfChanged();
    rt.refreshRoots(changedKeys);
  };

  const hasDraftRootDelta = (owners: OwnerGraph): boolean => {
    if (!getActiveEditorTransaction(rt.editor)) return false;
    const committedRoots = rt.editor.read.roots();

    if (committedRoots.length !== owners.order.length) return true;
    for (let i = 0; i < committedRoots.length; i += 1) {
      if (committedRoots[i].root !== owners.order[i]) return true;
    }

    return false;
  };

  const publish = (
    query: string,
    opts: NormalizedSearchOptions,
    followActive: boolean,
    replaceAfterPoint: Point | null = null
  ) => {
    const previousByRoot = rt.search?.byRoot;
    const owners = matcher.readOwnerGraph();
    const allRoots: RootKey[] = [MAIN_ROOT_KEY, ...owners.order];
    const byRoot = new Map<RootKey, RootSearchCache>();
    const activeRoots = new Set<RootKey>();
    const changedKeys = new Map<RootKey, Set<NodeKey>>();
    let fromDraft = hasDraftRootDelta(owners);
    let searchError: Error | null = null;
    let internal: CompiledQueryInternal | null = null;
    let compiled: CompiledFindRunner | null = null;
    let anyMatchesChanged = false;

    if (query) {
      try {
        const compiledHandle = compileSearchQuery(query, opts);

        internal = getCompiledQueryInternal(compiledHandle);
        compiled = toFindTextRangesQuery(internal);
      } catch (error) {
        searchError = error instanceof Error ? error : new Error(String(error));
      }
    }

    for (const root of allRoots) {
      const children = rt.readDraftChildren(root);

      if (!fromDraft && children !== rt.readCommittedChildren(root)) {
        fromDraft = true;
      }
      const prevCache = previousByRoot?.get(root);
      let found: FoundRanges = { keys: [], ranges: [] };

      if (compiled && !searchError) {
        try {
          found = matcher.findIn(root, children, compiled, opts);
        } catch (error) {
          searchError =
            error instanceof Error ? error : new Error(String(error));
        }
      }
      if (searchError) {
        if (prevCache && prevCache.matches.length > 0) {
          anyMatchesChanged = true;
          for (const key of prevCache.anchorKeys) {
            addRootKey(changedKeys, root, key);
          }
        }
        byRoot.set(root, {
          anchorKeys: [],
          children,
          matches: EMPTY_INDEXED_MATCHES,
        });
      } else {
        const nextRoot = matcher.toMatches(
          root,
          found,
          prevCache?.matches ?? EMPTY_INDEXED_MATCHES,
          prevCache?.anchorKeys ?? [],
          prevCache?.children,
          children,
          changedKeys
        );

        if (nextRoot.changed) anyMatchesChanged = true;
        if (nextRoot.matches.length > 0) activeRoots.add(root);
        byRoot.set(root, {
          anchorKeys: nextRoot.anchorKeys,
          children,
          matches: nextRoot.matches,
        });
      }
    }

    if (searchError) {
      activeRoots.clear();
      for (const [root, cache] of byRoot) {
        if (cache.matches.length > 0) {
          anyMatchesChanged = true;
          for (const key of cache.anchorKeys) {
            addRootKey(changedKeys, root, key);
          }
          byRoot.set(root, {
            anchorKeys: [],
            children: cache.children,
            matches: EMPTY_INDEXED_MATCHES,
          });
        }
      }
      if (previousByRoot) {
        for (const [root, prevCache] of previousByRoot) {
          if (prevCache.matches.length > 0) {
            anyMatchesChanged = true;
            for (const key of prevCache.anchorKeys) {
              addRootKey(changedKeys, root, key);
            }
          }
        }
      }
    } else if (previousByRoot) {
      for (const [root, prevCache] of previousByRoot) {
        if (byRoot.has(root)) continue;
        if (prevCache.matches.length > 0) {
          anyMatchesChanged = true;
          for (const key of prevCache.anchorKeys) {
            addRootKey(changedKeys, root, key);
          }
        }
      }
    }

    const built = searchError
      ? {
          byRootSegments: new Map<RootKey, readonly RootSegment[]>(),
          count: 0,
          segments: [] as readonly RootSegment[],
        }
      : buildSegments(byRoot, activeRoots, owners);

    if (
      !anyMatchesChanged &&
      rt.search &&
      (built.count !== rt.search.count ||
        !sameSegments(rt.search.segments, built.segments))
    ) {
      anyMatchesChanged = true;
    }

    if (rt.search?.fromDraft && !fromDraft && rt.heldByRoot.size > 0) {
      for (const [root, entry] of rt.heldByRoot) {
        if (entry.children === rt.readCommittedChildren(root)) continue;
        if (entry.keys === 'all') continue;
        for (const heldKey of entry.keys) {
          const aliveInCommitted = rt.inRoot(root, () =>
            Boolean(rt.editor.read.nodes.path(heldKey))
          );

          if (aliveInCommitted) {
            addRootKey(changedKeys, root, heldKey);
          } else {
            changedKeys.get(root)?.delete(heldKey);
          }
        }
      }
    }

    settle(
      {
        activeRoots,
        byRoot,
        byRootSegments: built.byRootSegments,
        compiled,
        count: built.count,
        failed: searchError !== null,
        fromDraft,
        internal,
        mergedMatches: null,
        options: opts,
        owners,
        query,
        schema: rt.editor.read.schema.identity(),
        segments: built.segments,
      },
      {
        changedKeys,
        error: searchError,
        followActive,
        matchesChanged: anyMatchesChanged,
        replaceAfterPoint,
      }
    );
  };

  const computeChangedSlice = (
    prevChildren: readonly Descendant[],
    nextChildren: readonly Descendant[],
    hintRange: readonly [number, number] | null
  ): Readonly<{ nextEnd: number; prefix: number; prevEnd: number }> => {
    if (hintRange) {
      const [rawStart, rawEnd] = hintRange;
      const delta = nextChildren.length - prevChildren.length;
      let prefix = rawStart;
      let nextEnd = rawEnd + 1;
      let prevEnd = nextEnd - delta;

      if (
        prefix >= 0 &&
        prevEnd >= prefix &&
        prevEnd <= prevChildren.length &&
        nextEnd <= nextChildren.length
      ) {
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
      }
    }

    const minLength = Math.min(prevChildren.length, nextChildren.length);
    let prefix = 0;

    while (
      prefix < minLength &&
      prevChildren[prefix] === nextChildren[prefix]
    ) {
      prefix += 1;
    }
    let prevEnd = prevChildren.length;
    let nextEnd = nextChildren.length;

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
    prevChildren: readonly Descendant[],
    nextChildren: readonly Descendant[],
    prefix: number,
    prevEnd: number,
    nextEnd: number
  ): boolean => {
    for (let i = prefix; i < prevEnd; i += 1) {
      if (hasContentRootOwner(rt.editor.read.schema, prevChildren[i])) {
        return true;
      }
    }
    for (let i = prefix; i < nextEnd; i += 1) {
      if (hasContentRootOwner(rt.editor.read.schema, nextChildren[i])) {
        return true;
      }
    }

    return false;
  };

  const updateRootCache = (
    root: RootKey,
    prevCache: RootSearchCache | undefined,
    nextChildren: readonly Descendant[],
    compiled: CompiledFindRunner,
    opts: NormalizedSearchOptions,
    changedKeys: Map<RootKey, Set<NodeKey>>,
    hintRange: readonly [number, number] | null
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
        isRootTextRun(rt.editor.read.schema, prevChildren) ||
        isRootTextRun(rt.editor.read.schema, nextChildren);
      const { nextEnd, prefix, prevEnd } = computeChangedSlice(
        prevChildren,
        nextChildren,
        hintRange
      );

      if (!textRunRoot && prevEnd === prefix + 1 && nextEnd === prefix + 1) {
        const subScope = getTextSearchScope(
          rt.editor.read.schema,
          [prevChildren[prefix]],
          [nextChildren[prefix]]
        );
        const scope = subScope ? [prefix, ...subScope.slice(1)] : null;

        if (scope) {
          let found: FoundRanges;

          try {
            found = matcher.findIn(root, nextChildren, compiled, opts, scope);
          } catch {
            return null;
          }
          const start = firstNotBefore(prevCache.matches, (match) =>
            PathApi.isBefore(match.range.anchor.path, scope)
          );
          const end = firstNotBefore(
            prevCache.matches,
            (match) => !PathApi.isAfter(match.range.anchor.path, scope)
          );
          const before = prevCache.matches.slice(start, end);
          const beforeKeys = prevCache.anchorKeys.slice(start, end);
          const keyless =
            found.keys.includes(null) || beforeKeys.includes(null);

          if (!keyless) {
            const scoped = matcher.toMatches(
              root,
              found,
              before,
              beforeKeys,
              prevChildren,
              nextChildren,
              changedKeys
            );
            const matchesChanged = scoped.changed;
            const matches = matchesChanged
              ? Object.freeze([
                  ...prevCache.matches.slice(0, start),
                  ...scoped.matches,
                  ...prevCache.matches.slice(end),
                ])
              : prevCache.matches;
            const anchorKeys = matchesChanged
              ? [
                  ...prevCache.anchorKeys.slice(0, start),
                  ...scoped.anchorKeys,
                  ...prevCache.anchorKeys.slice(end),
                ]
              : prevCache.anchorKeys;

            return {
              cache: { anchorKeys, children: nextChildren, matches },
              matchesChanged,
              shift: null,
              touchedOwners: scopeTouchedOwners(
                rt.editor.read.schema,
                prevChildren,
                nextChildren,
                scope
              ),
            };
          }
        }
      }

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
            const found = matcher.findIn(root, nextChildren, compiled, opts, [
              blockIndex,
            ]);

            windowRanges.push(...found.ranges);
            windowKeys.push(...found.keys);
          } catch {
            windowFailed = true;
            break;
          }
        }

        if (!windowFailed) {
          const matchStart = firstNotBefore(
            prevCache.matches,
            (match) => match.range.anchor.path[0] < prefix
          );
          const matchEnd = firstNotBefore(
            prevCache.matches,
            (match) => match.range.anchor.path[0] < prevEnd
          );
          const before = prevCache.matches.slice(matchStart, matchEnd);
          const beforeKeys = prevCache.anchorKeys.slice(matchStart, matchEnd);
          const keyless =
            windowKeys.includes(null) || beforeKeys.includes(null);

          if (!keyless) {
            const delta = nextChildren.length - prevChildren.length;
            const scoped = matcher.toMatches(
              root,
              { keys: windowKeys, ranges: windowRanges },
              before,
              beforeKeys,
              prevChildren,
              nextChildren,
              changedKeys
            );
            const tail =
              delta === 0
                ? prevCache.matches.slice(matchEnd)
                : prevCache.matches
                    .slice(matchEnd)
                    .map((match) => shiftMatchTop(match, delta));
            const matchesChanged =
              scoped.changed ||
              (delta !== 0 && matchEnd < prevCache.matches.length);
            const matches = matchesChanged
              ? Object.freeze([
                  ...prevCache.matches.slice(0, matchStart),
                  ...scoped.matches,
                  ...tail,
                ])
              : prevCache.matches;
            const anchorKeys = matchesChanged
              ? [
                  ...prevCache.anchorKeys.slice(0, matchStart),
                  ...scoped.anchorKeys,
                  ...prevCache.anchorKeys.slice(matchEnd),
                ]
              : prevCache.anchorKeys;
            const touchedOwners = sliceTouchedOwners(
              prevChildren,
              nextChildren,
              prefix,
              prevEnd,
              nextEnd
            );

            return {
              cache: { anchorKeys, children: nextChildren, matches },
              matchesChanged,
              shift:
                !touchedOwners && delta !== 0 ? { delta, from: prevEnd } : null,
              touchedOwners,
            };
          }
        }
      }

      fallbackTouchedOwners = sliceTouchedOwners(
        prevChildren,
        nextChildren,
        prefix,
        prevEnd,
        nextEnd
      );
      const fallbackDelta = nextChildren.length - prevChildren.length;

      if (!fallbackTouchedOwners && fallbackDelta !== 0) {
        fallbackShift = { delta: fallbackDelta, from: prevEnd };
      }
    }

    let found: FoundRanges;

    try {
      found = matcher.findIn(root, nextChildren, compiled, opts);
    } catch {
      return null;
    }
    const prevMatches = prevCache?.matches ?? EMPTY_INDEXED_MATCHES;
    const prevKeys = prevCache?.anchorKeys ?? [];
    const nextRoot = matcher.toMatches(
      root,
      found,
      prevMatches,
      prevKeys,
      prevCache?.children,
      nextChildren,
      changedKeys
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

  const setActiveIndexInternal = (index: number): boolean => {
    if (
      !rt.search ||
      rt.search.failed ||
      rt.search.count === 0 ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= rt.search.count
    ) {
      return false;
    }
    rt.txDraft = null;
    rt.releasePendingReplaceAfter();
    rt.releasePendingSkipAdvance();
    if (index === rt.currentActiveIndex) {
      rt.notifySnapshotIfChanged();

      return true;
    }

    const prevEntry = getMatchEntryAt(rt.search, rt.currentActiveIndex);
    const nextEntry = getMatchEntryAt(rt.search, index);

    if (!nextEntry) return false;

    rt.currentActiveIndex = index;
    const cached = rt.search.byRoot.get(nextEntry.root);

    matcher.anchorTo(
      cached &&
        rt.readDraftChildren(nextEntry.root) === cached.children &&
        isValidRangeInChildren(cached.children, nextEntry.match.range)
        ? nextEntry.match
        : undefined
    );

    const changedKeys = new Map<RootKey, Set<NodeKey>>();

    if (prevEntry) {
      addRootKey(changedKeys, prevEntry.root, prevEntry.anchorKey);
    }
    addRootKey(changedKeys, nextEntry.root, nextEntry.anchorKey);

    rt.notifySnapshotIfChanged();
    rt.refreshRoots(changedKeys);

    return true;
  };

  return {
    computeChangedSlice,
    hasDraftRootDelta,
    publish,
    setActiveIndexInternal,
    settle,
    sliceTouchedOwners,
    updateRootCache,
  };
};

export type ControllerIndexer = ReturnType<typeof createControllerIndexer>;
