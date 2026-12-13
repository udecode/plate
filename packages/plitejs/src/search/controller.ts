import { hasAuthoredRuntime } from '../core/authored-runtime';
import {
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
} from '../core/draft-selection';
import { getActiveEditorTransaction } from '../core/transaction-view';
import { createEditorViewRuntime } from '../editor-runtime-view';
import type {
  DecorationRefresh,
  Descendant,
  Editor,
  EditorCommit,
  EditorCoreUpdateTransaction,
  NodeKey,
  Point,
  RootKey,
} from '../index';
import { PointApi, RangeApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  getAttachedTelemetrySink,
  registerMemoryGovernorHost,
  registerTelemetryHost,
  runTelemetrySyncSpan,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';
import {
  addRootKey,
  applyIncrementalCommit,
  sameMatch,
} from './controller-index';
import {
  buildFullSearchState,
  type ControllerMutableSlots,
  createReplaceOps,
  findReplaceToken,
} from './controller-replace';
import {
  isAuthoredPreview,
  type ProjectedViewCache,
  readSearchControllerDecorations,
  REGISTERED_SEARCH_CONTROLLERS,
} from './decorations';
import { createForeignSearchManager } from './foreign-sources';
import {
  DEFAULT_SEARCH_OPTIONS,
  isValidRangeInChildren,
  type NormalizedSearchOptions,
  normalizeSearchOptions,
  sameSearchOptions,
} from './query';
import {
  createActiveAnchor,
  EMPTY_INDEXED_MATCHES,
  firstNotBefore,
  getGlobalIndexOf,
  getMatchEntryAt,
  materializeMatches,
  resolveActiveAnchorStart,
  resolveActiveIndex,
  resolveDeletedUnownedIndex,
  rootOfMatch,
  rootOfPoint,
  type SearchState,
} from './root-order';
import type {
  IndexedSearchMatch,
  SearchActiveEntry,
  SearchController,
  SearchControllerOptions,
  SearchControllerReplaceOptions,
  SearchControllerSnapshot,
  SearchMatchLocation,
  SearchOptions,
} from './types';

type HeldRootRefresh = Readonly<{
  children: readonly Descendant[];
  keys: Set<NodeKey> | 'all';
}>;

const sameSnapshot = (
  a: SearchControllerSnapshot,
  b: SearchControllerSnapshot
): boolean =>
  a.activeIndex === b.activeIndex &&
  a.activeMatch === b.activeMatch &&
  a.activeForeignMatch === b.activeForeignMatch &&
  a.caseSensitive === b.caseSensitive &&
  a.count === b.count &&
  a.foreignCount === b.foreignCount &&
  a.totalCount === b.totalCount &&
  a.error === b.error &&
  a.query === b.query &&
  a.regexp === b.regexp &&
  a.version === b.version &&
  a.wholeWord === b.wholeWord;

let nextSearchPoolSeq = 0;

/**
 * Create an incremental multi-root search controller over an `Editor`.
 * Tracks active matches across edits, keeps opaque match IDs stable across unrelated
 * edits, and isolates in-transaction draft reads on rollback.
 */
export const createSearchController = (
  editor: Editor,
  options?: SearchControllerOptions
): SearchController => {
  const slots: ControllerMutableSlots = {
    anchored: null,
    currentActiveIndex: -1,
    pendingReplaceAfter: null,
    pendingSkipAdvance: null,
    searchState: null,
    txDraft: null,
  };
  let currentError: Error | null = null;
  let currentVersion = 0;
  let destroyed = false;
  let nextMatchSeq = 0;
  let suppressNotifyDepth = 0;
  let pendingNotify = false;
  const projectedCache: ProjectedViewCache = {
    compiled: null,
    map: new WeakMap(),
  };
  let unregisterGovernorPool: (() => void) | null = null;

  const heldByRoot = new Map<RootKey, HeldRootRefresh>();
  const refreshers = new Map<
    RootKey,
    Set<(input: DecorationRefresh) => void>
  >();
  const snapshotListeners = new Set<
    (snapshot: SearchControllerSnapshot) => void
  >();

  const readCommittedChildren = (root: RootKey): readonly Descendant[] =>
    root === MAIN_ROOT_KEY ? editor.read.children() : editor.read.root(root);

  const readDraftChildren = (root: RootKey): readonly Descendant[] =>
    withTransactionSpecDraftRead(editor, () => readCommittedChildren(root));

  const allocMatchId = (key: NodeKey | null): string => {
    nextMatchSeq += 1;

    return `${key ?? ''}:${nextMatchSeq}`;
  };

  const releaseAnchored = () => {
    if (!slots.anchored) return;
    slots.anchored.anchor.release();
    for (const fallback of slots.anchored.fallbacks) fallback.release();
    slots.anchored = null;
  };

  const releasePendingReplaceAfter = () => {
    slots.pendingReplaceAfter?.anchor.release();
    slots.pendingReplaceAfter = null;
  };

  const releasePendingSkipAdvance = () => {
    slots.pendingSkipAdvance?.anchor.release();
    slots.pendingSkipAdvance = null;
  };

  const anchorTo = (
    match: IndexedSearchMatch | undefined,
    owners = slots.searchState?.owners
  ) => {
    releaseAnchored();
    if (match) slots.anchored = createActiveAnchor(editor, match, owners);
  };

  const foreign = createForeignSearchManager(editor, () => {
    const docCount =
      slots.searchState && !slots.searchState.failed
        ? slots.searchState.count
        : 0;
    const fState = foreign.state();

    if (
      docCount === 0 &&
      fState.matches.length > 0 &&
      fState.activeForeignIndex === -1
    ) {
      foreign.setActiveForeignIndex(0);
    } else if (
      docCount > 0 &&
      slots.currentActiveIndex === -1 &&
      fState.activeForeignIndex === -1
    ) {
      setActiveIndexInternal(0);
    }
    currentVersion += 1;
    notifySnapshotIfChanged();
  });

  const buildSnapshot = (): SearchControllerSnapshot => {
    const s = slots.searchState;
    const expectedOptions = s?.options ?? DEFAULT_SEARCH_OPTIONS;
    const docCount = s && !s.failed ? s.count : 0;
    const activeMatch =
      getMatchEntryAt(s, slots.currentActiveIndex)?.match ?? null;
    const fState = foreign.state();
    const activeForeignMatch =
      activeMatch === null ? fState.activeForeignMatch : null;
    const activeEntry: SearchActiveEntry | null = activeMatch
      ? Object.freeze({ kind: 'document' as const, match: activeMatch })
      : activeForeignMatch
        ? Object.freeze({ kind: 'foreign' as const, match: activeForeignMatch })
        : null;

    return Object.freeze({
      activeEntry,
      activeForeignMatch,
      activeIndex: slots.currentActiveIndex,
      activeMatch,
      caseSensitive: expectedOptions.caseSensitive,
      count: docCount,
      error: currentError,
      foreignCount: fState.matches.length,
      query: s?.query ?? '',
      regexp: expectedOptions.regexp,
      totalCount: docCount + fState.matches.length,
      version: currentVersion,
      wholeWord: expectedOptions.wholeWord,
    });
  };

  let cachedSnapshot: SearchControllerSnapshot = buildSnapshot();

  const notifySnapshotIfChanged = () => {
    if (suppressNotifyDepth > 0) {
      pendingNotify = true;

      return;
    }
    const next = buildSnapshot();

    if (sameSnapshot(cachedSnapshot, next)) return;
    cachedSnapshot = next;
    for (const listener of snapshotListeners) listener(cachedSnapshot);
  };

  const batchNotify = (fn: () => void) => {
    suppressNotifyDepth += 1;
    try {
      fn();
    } finally {
      suppressNotifyDepth -= 1;
      if (suppressNotifyDepth === 0 && pendingNotify) {
        pendingNotify = false;
        notifySnapshotIfChanged();
      }
    }
  };

  const emitRefresh = (root: RootKey, input: DecorationRefresh) => {
    const set = refreshers.get(root);

    if (set) for (const refresher of set) refresher(input);
  };

  const refreshRoots = (changedByRoot: ReadonlyMap<RootKey, Set<NodeKey>>) => {
    for (const [root, keys] of changedByRoot) {
      if (keys.size === 0) continue;
      const s = slots.searchState;
      const cached = s?.byRoot.get(root);

      if (cached && cached.children !== readCommittedChildren(root)) {
        const existing = heldByRoot.get(root);
        const same = existing && existing.children === cached.children;

        if (same && existing.keys === 'all') {
          heldByRoot.set(root, { children: cached.children, keys: 'all' });
        } else {
          const target =
            same && existing.keys !== 'all'
              ? existing.keys
              : new Set<NodeKey>();

          for (const key of keys) target.add(key);
          heldByRoot.set(root, { children: cached.children, keys: target });
        }
      } else if (!s || s.failed || !cached || cached.matches.length === 0) {
        emitRefresh(root, { clear: true, nodeKeys: [] });
      } else {
        emitRefresh(root, { nodeKeys: [...keys] });
      }
    }
  };

  const settle = (
    next: SearchState,
    opts: Readonly<{
      changedKeys: Map<RootKey, Set<NodeKey>>;
      error: Error | null;
      followActive: boolean;
      matchesChanged: boolean;
      replaceAfterPoint: Point | null;
    }>
  ) => {
    const {
      changedKeys,
      error,
      followActive,
      matchesChanged,
      replaceAfterPoint,
    } = opts;
    const previousSearch = slots.searchState;
    const previousActiveIndex = slots.currentActiveIndex;
    const previousActiveEntry = getMatchEntryAt(
      previousSearch,
      previousActiveIndex
    );
    const previousError = currentError;
    const stored = previousActiveEntry?.match;

    const activeAnchor =
      next.count > 0 &&
      followActive &&
      slots.anchored !== null &&
      sameMatch(stored, slots.anchored.match)
        ? slots.anchored
        : null;
    const primaryRange = activeAnchor ? activeAnchor.anchor.resolve() : null;
    const activeStart =
      replaceAfterPoint ??
      (primaryRange !== null
        ? RangeApi.start(primaryRange)
        : resolveActiveAnchorStart(activeAnchor));

    let nextActiveIndex = -1;

    if (followActive && foreign.state().activeForeignIndex >= 0) {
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
      foreign.setActiveForeignIndex(-1);
    } else if (
      followActive &&
      next.count === 0 &&
      foreign.matches().length > 0 &&
      foreign.state().activeForeignIndex === -1
    ) {
      foreign.setActiveForeignIndex(0);
    }

    const activeEntry = getMatchEntryAt(next, nextActiveIndex);
    const active = activeEntry?.match;

    slots.searchState = next;
    slots.currentActiveIndex = nextActiveIndex;
    currentError = error;

    const ownerGraphChanged =
      active !== undefined &&
      rootOfMatch(active) !== MAIN_ROOT_KEY &&
      next.owners !== previousSearch?.owners;

    if (
      !sameMatch(active, slots.anchored?.match) ||
      ownerGraphChanged ||
      (primaryRange && active && !RangeApi.equals(primaryRange, active.range))
    ) {
      anchorTo(active, next.owners);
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
      notifySnapshotIfChanged();
      if (changedKeys.size > 0) refreshRoots(changedKeys);

      return;
    }

    if (matchesChanged) currentVersion += 1;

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

    notifySnapshotIfChanged();
    refreshRoots(changedKeys);
  };

  const publish = (
    query: string,
    opts: NormalizedSearchOptions,
    followActive: boolean,
    replaceAfterPoint: Point | null = null
  ) => {
    const built = buildFullSearchState(
      editor,
      query,
      opts,
      slots.searchState,
      false,
      allocMatchId
    );

    if (
      slots.searchState?.fromDraft &&
      !built.state.fromDraft &&
      heldByRoot.size > 0
    ) {
      for (const [root, entry] of heldByRoot) {
        if (
          entry.children === readCommittedChildren(root) ||
          entry.keys === 'all'
        ) {
          continue;
        }
        for (const heldKey of entry.keys) {
          const alive = withEditorUpdateRootScope(editor, root, () =>
            Boolean(editor.read.nodes.path(heldKey))
          );

          if (alive) addRootKey(built.changedKeys, root, heldKey);
          else built.changedKeys.get(root)?.delete(heldKey);
        }
      }
    }

    settle(built.state, {
      changedKeys: built.changedKeys,
      error: built.error,
      followActive,
      matchesChanged: built.anyMatchesChanged,
      replaceAfterPoint,
    });
  };

  const setActiveIndexInternal = (index: number): boolean => {
    const s = slots.searchState;

    if (
      !s ||
      s.failed ||
      s.count === 0 ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= s.count
    ) {
      return false;
    }
    slots.txDraft = null;
    releasePendingReplaceAfter();
    releasePendingSkipAdvance();
    if (index === slots.currentActiveIndex) {
      notifySnapshotIfChanged();

      return true;
    }

    const prevEntry = getMatchEntryAt(s, slots.currentActiveIndex);
    const nextEntry = getMatchEntryAt(s, index);

    if (!nextEntry) return false;

    slots.currentActiveIndex = index;
    const cached = s.byRoot.get(nextEntry.root);

    anchorTo(
      cached &&
        readDraftChildren(nextEntry.root) === cached.children &&
        isValidRangeInChildren(cached.children, nextEntry.match.range)
        ? nextEntry.match
        : undefined
    );

    const changedKeys = new Map<RootKey, Set<NodeKey>>();

    if (prevEntry) addRootKey(changedKeys, prevEntry.root, prevEntry.anchorKey);
    addRootKey(changedKeys, nextEntry.root, nextEntry.anchorKey);

    notifySnapshotIfChanged();
    refreshRoots(changedKeys);

    return true;
  };

  const activateGlobal = (index: number): boolean => {
    const s = slots.searchState;
    const docCount = s && !s.failed ? s.count : 0;
    const foreignCount = foreign.matches().length;

    if (index >= 0 && index < docCount) {
      foreign.setActiveForeignIndex(-1);

      return setActiveIndexInternal(index);
    }
    if (index >= docCount && index < docCount + foreignCount) {
      if (slots.currentActiveIndex !== -1 && s) {
        const prevActive = getMatchEntryAt(s, slots.currentActiveIndex)?.match;

        slots.currentActiveIndex = -1;
        releaseAnchored();
        if (prevActive) {
          emitRefresh(rootOfPoint(prevActive.range.anchor), {
            nodeKeys: 'all',
          });
        }
      }
      foreign.setActiveForeignIndex(index - docCount);
      currentVersion += 1;
      notifySnapshotIfChanged();

      return true;
    }

    return setActiveIndexInternal(index);
  };

  const replaceOps = createReplaceOps({
    allocMatchId,
    editor,
    publish,
    readCommittedChildren,
    readDraftChildren,
    releasePendingReplaceAfter,
    releasePendingSkipAdvance,
    setActiveIndexInternal,
    slots,
  });

  const runInTx = <T>(
    targetView: Editor,
    fn: (tx: EditorCoreUpdateTransaction) => T
  ): T => {
    const activeTx = getActiveEditorTransaction(targetView);

    if (activeTx) return fn(activeTx);
    let result!: T;

    targetView.update((tx) => {
      result = fn(tx);
    });

    return result;
  };

  const handleCommit = (commit: EditorCommit) => {
    if (destroyed) return;
    slots.txDraft = null;
    const replaceAfterPoint =
      slots.pendingReplaceAfter &&
      commit.annotations[findReplaceToken.key] ===
        slots.pendingReplaceAfter.token
        ? slots.pendingReplaceAfter.anchor.resolve()
        : null;

    releasePendingReplaceAfter();

    const s = slots.searchState;

    if (s && !s.query) {
      for (const root of commit.changes.deleteRoots) {
        s.byRoot.delete(root);
        s.activeRoots.delete(root);
      }
    }

    if (s?.query) {
      if (
        s.schema !== editor.read.schema.identity() ||
        s.failed ||
        s.fromDraft
      ) {
        publish(s.query, s.options, true, replaceAfterPoint);
      } else {
        const result = applyIncrementalCommit(
          editor,
          s,
          commit,
          readDraftChildren,
          allocMatchId
        );

        if (result === 'fallback') {
          publish(s.query, s.options, true, replaceAfterPoint);
        } else if (result !== 'noop') {
          batchNotify(() => {
            foreign.reorder();
            settle(result.nextState, {
              changedKeys: result.changedKeys,
              error: null,
              followActive: true,
              matchesChanged: result.matchesChanged,
              replaceAfterPoint,
            });
          });
        }
      }
    }

    if (heldByRoot.size > 0) {
      const entries = [...heldByRoot];

      heldByRoot.clear();
      for (const [root, entry] of entries) {
        if (entry.children === readCommittedChildren(root)) {
          emitRefresh(root, {
            nodeKeys: entry.keys === 'all' ? 'all' : [...entry.keys],
          });
        } else if (!slots.searchState?.query) {
          emitRefresh(root, { nodeKeys: 'all' });
        }
      }
    }
  };

  const resolveWriteView = (
    opts?: SearchControllerReplaceOptions
  ): Editor | null => {
    const baseView = opts?.view ?? editor;

    if (opts?.intent !== 'propose') return baseView;
    if (!hasAuthoredRuntime(baseView) || isAuthoredPreview(baseView)) {
      return null;
    }

    return createEditorViewRuntime(baseView, {
      authored: { intent: 'propose' },
      ...(opts.authorId !== undefined ? { authorId: opts.authorId } : {}),
    });
  };

  const unsubscribeCommit =
    options?.commitMode === 'manual'
      ? null
      : editor.subscribeCommit(handleCommit);

  const resolveSearchSink = () =>
    getAttachedTelemetrySink(controller) ?? getAttachedTelemetrySink(editor);

  const searchApi = (query: string, opts?: SearchOptions) =>
    runTelemetrySyncSpan(resolveSearchSink(), TelemetryOp.SearchQuery, () => {
      slots.txDraft = null;
      releasePendingReplaceAfter();
      releasePendingSkipAdvance();
      const normalized = normalizeSearchOptions(opts);
      const s = slots.searchState;

      if (
        !s ||
        query !== s.query ||
        !sameSearchOptions(normalized, s.options) ||
        s.failed ||
        s.fromDraft ||
        s.schema !== editor.read.schema.identity() ||
        getActiveEditorTransaction(editor) !== null
      ) {
        batchNotify(() => {
          publish(query, normalized, false);
          const failed = slots.searchState?.failed ?? false;

          foreign.query(query, normalized, failed);
          foreign.setActiveForeignIndex(
            !failed &&
              query !== '' &&
              (slots.searchState?.count ?? 0) === 0 &&
              foreign.matches().length > 0
              ? 0
              : -1
          );
        });
      }

      notifySnapshotIfChanged();
    });

  const controller: SearchController = Object.freeze({
    clear: () => {
      foreign.clear();
      searchApi('');
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      unsubscribeCommit?.();
      foreign.destroy();
      releaseAnchored();
      releasePendingReplaceAfter();
      releasePendingSkipAdvance();
      slots.txDraft = null;
      projectedCache.map = new WeakMap();
      projectedCache.compiled = null;
      refreshers.clear();
      snapshotListeners.clear();
      heldByRoot.clear();
      unregisterGovernorPool?.();
      unregisterGovernorPool = null;
    },
    foreignMatches: () => foreign.matches(),
    handleCommit,
    matchAt: (point: Point): SearchMatchLocation | null => {
      const s = slots.searchState;

      if (!s || s.failed || s.count === 0) return null;
      const root = rootOfPoint(point);
      const cache = s.byRoot.get(root);

      if (!cache || cache.matches.length === 0) return null;

      const localIndex = firstNotBefore(
        cache.matches,
        (m) => PointApi.compare(RangeApi.end(m.range), point) < 0
      );
      const match = cache.matches[localIndex];

      if (
        !match ||
        PointApi.compare(RangeApi.start(match.range), point) > 0 ||
        PointApi.compare(point, RangeApi.end(match.range)) > 0
      ) {
        return null;
      }
      const index = getGlobalIndexOf(s, root, localIndex);

      return index === -1 ? null : { index, match };
    },
    matches: (
      opts?: Readonly<{ root?: RootKey }>
    ): readonly IndexedSearchMatch[] => {
      const s = slots.searchState;

      if (!s || s.failed || s.count === 0) return EMPTY_INDEXED_MATCHES;

      return opts?.root !== undefined
        ? (s.byRoot.get(opts.root)?.matches ?? EMPTY_INDEXED_MATCHES)
        : materializeMatches(s);
    },
    move: (delta: -1 | 1) => {
      const s = slots.searchState;

      if (!s || s.failed) return;
      const docCount = s.count;
      const totalCount = docCount + foreign.matches().length;

      if (totalCount === 0) return;
      const currentForeign = foreign.state().activeForeignIndex;
      const currentGlobal =
        slots.currentActiveIndex >= 0
          ? slots.currentActiveIndex
          : currentForeign >= 0
            ? docCount + currentForeign
            : 0;

      activateGlobal((currentGlobal + delta + totalCount) % totalCount);
    },
    observeDecorations: (view, refresher) => {
      const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;
      const set = refreshers.get(viewRoot) ?? new Set();

      set.add(refresher);
      refreshers.set(viewRoot, set);
      if (!slots.searchState || slots.searchState.failed) {
        refresher({ nodeKeys: [] });
      }

      return () => {
        const current = refreshers.get(viewRoot);

        if (!current) return;
        current.delete(refresher);
        if (current.size === 0) refreshers.delete(viewRoot);
      };
    },
    readDecorations: (view, entry, readOpts) =>
      readSearchControllerDecorations(
        slots.searchState,
        slots.currentActiveIndex,
        readCommittedChildren,
        projectedCache,
        view,
        entry,
        readOpts
      ),
    registerForeignSource: (source) => foreign.register(source),
    replace: (replacement, opts) =>
      runTelemetrySyncSpan(
        resolveSearchSink(),
        TelemetryOp.SearchReplace,
        () => {
          const targetView = resolveWriteView(opts);

          return targetView
            ? runInTx(targetView, (tx) =>
                replaceOps.replaceInTx(targetView, tx, replacement, opts)
              )
            : false;
        }
      ),
    replaceAll: (replacement, opts) =>
      runTelemetrySyncSpan(
        resolveSearchSink(),
        TelemetryOp.SearchReplace,
        () => {
          const targetView = resolveWriteView(opts);

          return targetView
            ? runInTx(targetView, (tx) =>
                replaceOps.replaceAllInTx(targetView, tx, replacement, opts)
              )
            : 0;
        }
      ),
    replaceForeignMatch: (id, replacement) => foreign.replace(id, replacement),
    revealForeignMatch: (id) => foreign.reveal(id),
    search: searchApi,
    select: (opts) => runInTx(opts?.view ?? editor, replaceOps.selectInTx),
    setActiveIndex: activateGlobal,
    snapshot: () => cachedSnapshot,
    subscribe: (listener) => {
      snapshotListeners.add(listener);

      return () => {
        snapshotListeners.delete(listener);
      };
    },
  });

  REGISTERED_SEARCH_CONTROLLERS.add(controller);
  registerTelemetryHost(controller);
  registerMemoryGovernorHost(controller, {
    attach: (governor) => {
      nextSearchPoolSeq += 1;
      const estimatePinnedBytes = (): number => {
        const s = slots.searchState;

        if (!s) return 0;
        let bytes = 0;

        for (const rootCache of s.byRoot.values()) {
          bytes += 128 + rootCache.matches.length * 160;
        }

        return bytes;
      };
      const estimateDisposableBytes = (): number =>
        slots.searchState?.mergedMatches
          ? slots.searchState.mergedMatches.length * 96
          : 0;

      const unregister = governor.registerPool({
        evictBytes: (targetBytes) => {
          if (targetBytes <= 0) return 0;
          const disposable = estimateDisposableBytes();

          if (slots.searchState) slots.searchState.mergedMatches = null;
          projectedCache.map = new WeakMap();
          projectedCache.compiled = null;

          return disposable;
        },
        id: `search:${nextSearchPoolSeq}`,
        pinnedBytes: estimatePinnedBytes,
        tier: 0,
        usedBytes: () => estimatePinnedBytes() + estimateDisposableBytes(),
      });

      unregisterGovernorPool = unregister;

      return () => {
        unregister();
        if (unregisterGovernorPool === unregister) {
          unregisterGovernorPool = null;
        }
      };
    },
  });

  return controller;
};
