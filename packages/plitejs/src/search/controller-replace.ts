import {
  afterActiveTransactionEnds,
  getActiveEditorTransaction,
  getActiveEditorUpdateId,
  isEditorDryRun,
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
} from '../core/public-state';
import type {
  Anchor,
  Descendant,
  Editor,
  EditorCanonicalUpdateTag,
  EditorCoreUpdateTransaction,
  NodeKey,
  Point,
  Range,
  RootKey,
} from '../index';
import { defineUpdateAnnotation, ElementApi, RangeApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  findMatchesInChildren,
  markCacheKeys,
  reconcileMatches,
  sameMatch,
} from './controller-index';
import {
  type CachedRunSegment,
  checkReplaceableTextRange,
  type CompiledQueryInternal,
  compileSearchQuery,
  compileStickyCaptureRegExp,
  getCompiledQueryInternal,
  isValidRangeInChildren,
  type NormalizedSearchOptions,
  planTextMatchReplacement,
} from './query';
import {
  type ActiveAnchor,
  buildSegments,
  EMPTY_INDEXED_MATCHES,
  getMatchEntryAt,
  type OwnerGraph,
  readOwnerGraph,
  resolveActiveIndex,
  type RootSearchCache,
  type RootSegment,
  sameSegments,
  type SearchState,
} from './root-order';
import type { SearchReplaceOptions } from './types';

export const findReplaceToken = defineUpdateAnnotation<number>({
  key: 'find.replaceToken',
});

const HISTORY_TAGS = [
  'history-isolate',
  'history-merge',
  'history-push',
  'history-skip',
] as const satisfies readonly EditorCanonicalUpdateTag[];

type TxDraftState = Readonly<{
  activeIndex: number;
  search: SearchState;
  tx: object;
}>;

type PendingReplaceAfter = Readonly<{
  anchor: Anchor<Point>;
  root: RootKey;
  token: number;
  tx: object;
}>;

export type ControllerMutableSlots = {
  anchored: ActiveAnchor | null;
  currentActiveIndex: number;
  pendingReplaceAfter: PendingReplaceAfter | null;
  pendingSkipAdvance: Readonly<{ anchor: Anchor<Point>; token: number }> | null;
  searchState: SearchState | null;
  txDraft: TxDraftState | null;
};

export type ControllerReplaceHost = Readonly<{
  allocMatchId: (key: NodeKey | null) => string;
  editor: Editor;
  publish: (
    query: string,
    opts: NormalizedSearchOptions,
    followActive: boolean,
    replaceAfterPoint?: Point | null
  ) => void;
  readCommittedChildren: (root: RootKey) => readonly Descendant[];
  readDraftChildren: (root: RootKey) => readonly Descendant[];
  releasePendingReplaceAfter: () => void;
  releasePendingSkipAdvance: () => void;
  setActiveIndexInternal: (index: number) => boolean;
  slots: ControllerMutableSlots;
}>;

const hasDraftRootDelta = (editor: Editor, owners: OwnerGraph): boolean => {
  if (!getActiveEditorTransaction(editor)) return false;
  const committedRoots = editor.read.roots();

  return (
    committedRoots.length !== owners.order.length ||
    committedRoots.some((entry, i) => entry.root !== owners.order[i])
  );
};

/** Unified full-root scan used by both `publish` and mid-transaction `txDraft`. */
export const buildFullSearchState = (
  editor: Editor,
  query: string,
  opts: NormalizedSearchOptions,
  baseSearch: SearchState | null,
  reuseUnchangedRoots: boolean,
  allocMatchId: (key: NodeKey | null) => string
) => {
  const previousByRoot = baseSearch?.byRoot;
  const owners = readOwnerGraph(editor);
  const allRoots: RootKey[] = [MAIN_ROOT_KEY, ...owners.order];
  const byRoot = new Map<RootKey, RootSearchCache>();
  const activeRoots = new Set<RootKey>();
  const changedKeys = new Map<RootKey, Set<NodeKey>>();
  const schemaIdentity = editor.read.schema.identity();
  let fromDraft = reuseUnchangedRoots || hasDraftRootDelta(editor, owners);
  let searchError: Error | null = null;
  let internal: CompiledQueryInternal | null = null;
  let anyMatchesChanged = false;

  const readCommitted = (root: RootKey) =>
    root === MAIN_ROOT_KEY ? editor.read.children() : editor.read.root(root);

  if (query) {
    try {
      internal = getCompiledQueryInternal(compileSearchQuery(query, opts));
    } catch (error) {
      searchError = error instanceof Error ? error : new Error(String(error));
    }
  }

  for (const root of allRoots) {
    const committed = readCommitted(root);
    const children = withTransactionSpecDraftRead(editor, () =>
      readCommitted(root)
    );

    if (!fromDraft && children !== committed) fromDraft = true;
    const prevCache = previousByRoot?.get(root);

    if (
      reuseUnchangedRoots &&
      !searchError &&
      prevCache &&
      prevCache.children === children &&
      baseSearch?.schema === schemaIdentity
    ) {
      if (prevCache.matches.length > 0) activeRoots.add(root);
      byRoot.set(root, prevCache);
      continue;
    }

    let found = {
      keys: [] as ReadonlyArray<NodeKey | null>,
      ranges: [] as readonly Range[],
    };

    if (internal && !internal.isEmpty && !searchError) {
      try {
        found = findMatchesInChildren(editor, root, children, internal);
      } catch (error) {
        searchError = error instanceof Error ? error : new Error(String(error));
      }
    }

    if (searchError) {
      if (markCacheKeys(changedKeys, root, prevCache)) anyMatchesChanged = true;
      byRoot.set(root, {
        anchorKeys: [],
        children,
        matches: EMPTY_INDEXED_MATCHES,
      });
    } else {
      const nextRoot = reconcileMatches(
        root,
        found,
        prevCache?.matches ?? EMPTY_INDEXED_MATCHES,
        prevCache?.anchorKeys ?? [],
        prevCache?.children,
        children,
        changedKeys,
        allocMatchId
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
      if (markCacheKeys(changedKeys, root, cache)) {
        anyMatchesChanged = true;
        byRoot.set(root, {
          anchorKeys: [],
          children: cache.children,
          matches: EMPTY_INDEXED_MATCHES,
        });
      }
    }
    if (previousByRoot) {
      for (const [root, prevCache] of previousByRoot) {
        if (markCacheKeys(changedKeys, root, prevCache)) {
          anyMatchesChanged = true;
        }
      }
    }
  } else if (previousByRoot) {
    for (const [root, prevCache] of previousByRoot) {
      if (!byRoot.has(root) && markCacheKeys(changedKeys, root, prevCache)) {
        anyMatchesChanged = true;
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
    baseSearch &&
    (built.count !== baseSearch.count ||
      !sameSegments(baseSearch.segments, built.segments))
  ) {
    anyMatchesChanged = true;
  }

  return {
    anyMatchesChanged,
    changedKeys,
    error: searchError,
    state: {
      activeRoots,
      byRoot,
      byRootSegments: built.byRootSegments,
      count: built.count,
      failed: searchError !== null,
      fromDraft,
      internal,
      mergedMatches: null,
      options: opts,
      owners,
      query,
      schema: schemaIdentity,
      segments: built.segments,
    } satisfies SearchState,
  };
};

export const createReplaceOps = (host: ControllerReplaceHost) => {
  const { editor, slots } = host;
  let nextReplaceToken = 0;
  let nextSkipToken = 0;

  const inRoot = <T>(root: RootKey, fn: () => T): T =>
    withEditorUpdateRootScope(editor, root, fn);

  const activeDraftOrCommitted = () => {
    const activeTx = getActiveEditorTransaction(editor);
    const activeId = getActiveEditorUpdateId(editor) ?? activeTx;

    return activeId && slots.txDraft && slots.txDraft.tx === activeId
      ? {
          activeIndex: slots.txDraft.activeIndex,
          activeTx,
          search: slots.txDraft.search,
        }
      : {
          activeIndex: slots.currentActiveIndex,
          activeTx,
          search: slots.searchState,
        };
  };

  const ensureFreshForUpdate = (
    opts?: Readonly<{
      consumeReplaceAfter?: boolean;
      rootsToCheck?: Iterable<RootKey>;
    }>
  ): Readonly<{ activeIndex: number; search: SearchState }> | null => {
    const committedSearch = slots.searchState;

    if (!committedSearch || !committedSearch.query || committedSearch.failed) {
      return null;
    }
    const activeTx = getActiveEditorTransaction(editor);
    const activeId = getActiveEditorUpdateId(editor) ?? activeTx;
    const consumeReplaceAfter = opts?.consumeReplaceAfter ?? true;

    if (slots.txDraft && slots.txDraft.tx !== activeId) slots.txDraft = null;

    let replaceAfterPoint: Point | null = null;

    if (slots.pendingReplaceAfter) {
      if (activeId && slots.pendingReplaceAfter.tx === activeId) {
        replaceAfterPoint = slots.pendingReplaceAfter.anchor.resolve();
        if (consumeReplaceAfter) host.releasePendingReplaceAfter();
      } else {
        host.releasePendingReplaceAfter();
      }
    }

    const { activeIndex: baseActiveIndex, search: baseSearch } =
      activeDraftOrCommitted();

    if (!baseSearch) return null;

    let stale =
      replaceAfterPoint !== null ||
      baseSearch.schema !== editor.read.schema.identity() ||
      hasDraftRootDelta(editor, baseSearch.owners) ||
      (baseSearch === committedSearch && committedSearch.fromDraft);

    if (!stale) {
      const targetRoots = opts?.rootsToCheck ?? [
        MAIN_ROOT_KEY,
        ...baseSearch.owners.order,
      ];

      for (const root of targetRoots) {
        const cached = baseSearch.byRoot.get(root);

        if (!cached || host.readDraftChildren(root) !== cached.children) {
          stale = true;
          break;
        }
      }
    }

    if (!stale) {
      return baseSearch.failed || baseSearch.count === 0
        ? null
        : { activeIndex: baseActiveIndex, search: baseSearch };
    }

    const hasDraftChanges =
      hasDraftRootDelta(editor, baseSearch.owners) ||
      [MAIN_ROOT_KEY, ...baseSearch.owners.order].some(
        (root) =>
          host.readDraftChildren(root) !== host.readCommittedChildren(root)
      );

    if (activeId && (replaceAfterPoint !== null || hasDraftChanges)) {
      const built = buildFullSearchState(
        editor,
        baseSearch.query,
        baseSearch.options,
        baseSearch,
        true,
        host.allocMatchId
      );

      if (built.error) return null;
      if (built.state.count === 0) {
        slots.txDraft = { activeIndex: -1, search: built.state, tx: activeId };

        return null;
      }

      const stored = getMatchEntryAt(baseSearch, baseActiveIndex)?.match;
      const primaryRange =
        replaceAfterPoint === null &&
        baseSearch === committedSearch &&
        slots.anchored !== null &&
        sameMatch(stored, slots.anchored.match)
          ? slots.anchored.anchor.resolve()
          : null;
      const nextActiveIndex =
        replaceAfterPoint !== null
          ? resolveActiveIndex(built.state, replaceAfterPoint, 'after-start')
          : primaryRange !== null
            ? resolveActiveIndex(
                built.state,
                RangeApi.start(primaryRange),
                'after-end'
              )
            : Math.max(0, baseActiveIndex) % built.state.count;

      slots.txDraft = {
        activeIndex: nextActiveIndex,
        search: built.state,
        tx: activeId,
      };

      return { activeIndex: nextActiveIndex, search: built.state };
    }

    slots.txDraft = null;
    host.publish(
      committedSearch.query,
      committedSearch.options,
      true,
      replaceAfterPoint
    );

    return slots.searchState &&
      !slots.searchState.failed &&
      slots.searchState.count > 0
      ? { activeIndex: slots.currentActiveIndex, search: slots.searchState }
      : null;
  };

  const applySingleReplacement = (
    tx: EditorCoreUpdateTransaction,
    matchRoot: RootKey,
    range: Range,
    replacement: string
  ): boolean => {
    const beforeChildren = host.readDraftChildren(matchRoot);
    const activeTx = getActiveEditorTransaction(editor) ?? tx;

    inRoot(matchRoot, () => {
      if (replacement.length === 0) activeTx.text.delete({ at: range });
      else activeTx.text.insert(replacement, { at: range });
    });

    return host.readDraftChildren(matchRoot) !== beforeChildren;
  };

  const isReplaceable = (
    tx: EditorCoreUpdateTransaction,
    matchRoot: RootKey,
    range: Range
  ): boolean =>
    checkReplaceableTextRange(
      editor,
      matchRoot,
      host.readDraftChildren(matchRoot),
      range,
      (node) => tx.nodes.isContent(node),
      (node) => ElementApi.isElement(node) && tx.schema.isVoid(node)
    ) === 'ok';

  const ensureHistoryTag = (tx: EditorCoreUpdateTransaction) => {
    if (!HISTORY_TAGS.some((tag) => tx.tags.has(tag))) {
      tx.tags.add('history-isolate');
    }
  };

  const selectInTx = (tx: EditorCoreUpdateTransaction): boolean => {
    const { activeIndex, activeTx, search } = activeDraftOrCommitted();
    const current = getMatchEntryAt(search, activeIndex);
    const resolved = slots.searchState?.query
      ? ensureFreshForUpdate({
          consumeReplaceAfter: false,
          rootsToCheck: current ? [current.root] : undefined,
        })
      : null;
    const entry = resolved
      ? getMatchEntryAt(resolved.search, resolved.activeIndex)
      : null;

    if (
      !entry ||
      !isValidRangeInChildren(
        host.readDraftChildren(entry.root),
        entry.match.range
      )
    ) {
      return false;
    }
    inRoot(entry.root, () => {
      (activeTx ?? tx).selection.set(entry.match.range);
    });

    return true;
  };

  const replaceInTx = (
    view: Editor,
    tx: EditorCoreUpdateTransaction,
    replacement: string,
    opts?: SearchReplaceOptions
  ): boolean => {
    if (view.read.view.isReadOnly()) return false;
    const resolved = ensureFreshForUpdate();

    if (!resolved) return false;
    const entry = getMatchEntryAt(resolved.search, resolved.activeIndex);

    if (!entry) return false;
    const activeTx = getActiveEditorTransaction(editor) ?? tx;
    const activeId = getActiveEditorUpdateId(editor) ?? activeTx;

    const advanceSkipped = () => {
      if (resolved.search.count <= 1) return;
      const nextIndex = (resolved.activeIndex + 1) % resolved.search.count;
      const nextEntry = getMatchEntryAt(resolved.search, nextIndex);

      if (!nextEntry) return;
      slots.txDraft = {
        activeIndex: nextIndex,
        search: resolved.search,
        tx: activeId,
      };
      host.releasePendingSkipAdvance();
      nextSkipToken += 1;
      const skipToken = nextSkipToken;

      slots.pendingSkipAdvance = {
        anchor: inRoot(nextEntry.root, () =>
          editor.anchor(RangeApi.start(nextEntry.match.range), {
            association: 'forward',
            deletion: 'nearest',
          })
        ),
        token: skipToken,
      };
      const applySkipAfterTx = () => {
        if (
          isEditorDryRun(editor) ||
          slots.pendingSkipAdvance?.token !== skipToken
        ) {
          return;
        }
        const targetPoint = slots.pendingSkipAdvance.anchor.resolve();

        host.releasePendingSkipAdvance();
        const latest = slots.searchState;

        if (!latest || latest.failed || latest.count === 0) return;
        host.setActiveIndexInternal(
          targetPoint
            ? resolveActiveIndex(latest, targetPoint, 'after-start')
            : nextIndex % latest.count
        );
      };

      if (!afterActiveTransactionEnds(editor, applySkipAfterTx)) {
        applySkipAfterTx();
      }
    };

    if (!isReplaceable(tx, entry.root, entry.match.range)) {
      advanceSkipped();

      return false;
    }

    const planned = planTextMatchReplacement(
      editor,
      tx.schema,
      entry.root,
      host.readDraftChildren(entry.root),
      entry.match.range,
      replacement,
      {
        expandCaptures: opts?.expandCaptures,
        preserveCase: opts?.preserveCase,
        regexp: resolved.search.options.regexp,
        wholeWord: resolved.search.options.wholeWord,
      },
      compileStickyCaptureRegExp(resolved.search.internal, opts?.expandCaptures)
    );

    if (!planned || planned.matchedText === planned.replacement) {
      advanceSkipped();

      return false;
    }

    host.releasePendingReplaceAfter();
    host.releasePendingSkipAdvance();
    const afterAnchor = inRoot(entry.root, () =>
      editor.anchor(RangeApi.end(entry.match.range), {
        association: 'forward',
        deletion: 'nearest',
      })
    );

    try {
      if (
        !applySingleReplacement(
          tx,
          entry.root,
          entry.match.range,
          planned.replacement
        )
      ) {
        afterAnchor.release();

        return false;
      }
      ensureHistoryTag(activeTx);
      nextReplaceToken += 1;
      activeTx.annotations.set(findReplaceToken, nextReplaceToken);
      slots.pendingReplaceAfter = {
        anchor: afterAnchor,
        root: entry.root,
        token: nextReplaceToken,
        tx: activeId,
      };

      return true;
    } catch (error) {
      afterAnchor.release();
      host.releasePendingReplaceAfter();
      throw error;
    }
  };

  const replaceAllInTx = (
    view: Editor,
    tx: EditorCoreUpdateTransaction,
    replacement: string,
    opts?: SearchReplaceOptions
  ): number => {
    if (view.read.view.isReadOnly()) return 0;
    const resolved = ensureFreshForUpdate();

    if (!resolved) return 0;

    const stickyRegexp = compileStickyCaptureRegExp(
      resolved.search.internal,
      opts?.expandCaptures
    );
    const batchByRoot = new Map<
      RootKey,
      Array<Readonly<{ range: Range; text: string }>>
    >();
    const runCaches = new Map<
      RootKey,
      Map<string, readonly CachedRunSegment[]>
    >();
    let totalEligible = 0;

    for (const seg of resolved.search.segments) {
      const cache = resolved.search.byRoot.get(seg.root);

      if (!cache) continue;
      const rootChildren = host.readDraftChildren(seg.root);
      const runCache = runCaches.get(seg.root) ?? new Map();

      runCaches.set(seg.root, runCache);
      for (let i = seg.localStart; i < seg.localEnd; i += 1) {
        const match = cache.matches[i];

        if (!isReplaceable(tx, seg.root, match.range)) continue;
        const planned = planTextMatchReplacement(
          editor,
          tx.schema,
          seg.root,
          rootChildren,
          match.range,
          replacement,
          {
            expandCaptures: opts?.expandCaptures,
            preserveCase: opts?.preserveCase,
            regexp: resolved.search.options.regexp,
            wholeWord: resolved.search.options.wholeWord,
          },
          stickyRegexp,
          runCache
        );

        if (!planned || planned.matchedText === planned.replacement) continue;
        const list = batchByRoot.get(seg.root) ?? [];

        list.push({ range: match.range, text: planned.replacement });
        batchByRoot.set(seg.root, list);
        totalEligible += 1;
      }
    }

    if (totalEligible === 0) return 0;

    ensureHistoryTag(getActiveEditorTransaction(editor) ?? tx);
    host.releasePendingReplaceAfter();
    host.releasePendingSkipAdvance();

    let replaced = 0;

    for (const [root, items] of batchByRoot) {
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const item = items[i];

        if (
          isReplaceable(tx, root, item.range) &&
          applySingleReplacement(tx, root, item.range, item.text)
        ) {
          replaced += 1;
        }
      }
    }

    return replaced;
  };

  return { replaceAllInTx, replaceInTx, selectInTx };
};
