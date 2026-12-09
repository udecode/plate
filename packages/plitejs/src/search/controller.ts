import { hasAuthoredRuntime } from '../core/authored-runtime';
import { isDocumentView } from '../core/document-view-read';
import { getActiveEditorTransaction } from '../core/public-state';
import { createEditorViewRuntime } from '../editor-runtime-view';
import type {
  Decoration,
  DecorationRefresh,
  Editor,
  EditorCommit,
  NodeEntry,
  NodeKey,
  Point,
  RootKey,
} from '../index';
import { NodeApi, PathApi, PointApi, RangeApi, TextApi } from '../index';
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
  buildSegments,
  EMPTY_INDEXED_MATCHES,
  firstNotBefore,
  freezeMatch,
  recordParentShift,
  rootOfPoint,
  type RootSearchCache,
  sameMatch,
  sameSegments,
  stampRoot,
} from './controller-helpers';
import { createControllerIndexer } from './controller-index';
import { createControllerMatcher } from './controller-match';
import { createControllerReplacer } from './controller-replace';
import {
  CONTROLLER_BRIDGES,
  createControllerRuntime,
  defaultFindAttributes,
  findReplaceToken,
  getGlobalIndexOf,
  getMatchAt,
  getSearchControllerBridge,
  isAuthoredPreview,
  materializeMatches,
  type SearchDecorationReadOptions,
} from './controller-state';
import { normalizeSearchOptions, sameSearchOptions } from './query';
import type {
  IndexedSearchMatch,
  SearchController,
  SearchControllerOptions,
  SearchControllerReplaceOptions,
  SearchControllerSnapshot,
  SearchMatchLocation,
  SearchOptions,
} from './types';

export { getSearchControllerBridge };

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
  const rt = createControllerRuntime(editor);
  const matcher = createControllerMatcher(rt);
  const indexer = createControllerIndexer(rt, matcher);

  rt.activateDocumentIndex = (index: number) => {
    indexer.setActiveIndexInternal(index);
  };
  const replacer = createControllerReplacer(rt, matcher, indexer);
  let unregisterGovernorPool: (() => void) | null = null;

  const observeDecorations = (
    view: Editor,
    refresher: (input: DecorationRefresh) => void
  ): (() => void) => {
    const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;
    let set = rt.refreshers.get(viewRoot);

    if (!set) {
      set = new Set();
      rt.refreshers.set(viewRoot, set);
    }
    set.add(refresher);
    if (!rt.search || rt.search.failed) {
      refresher({ nodeKeys: [] });
    }

    return () => {
      const current = rt.refreshers.get(viewRoot);

      if (!current) return;
      current.delete(refresher);
      if (current.size === 0) rt.refreshers.delete(viewRoot);
    };
  };

  const readDecorations = (
    view: Editor,
    entry: NodeEntry,
    readOpts?: SearchDecorationReadOptions
  ): readonly Decoration[] => {
    const [node, path] = entry;

    if (!TextApi.isText(node) || !rt.search || rt.search.failed) return [];
    const viewRoot = view.read.view.root() ?? MAIN_ROOT_KEY;
    const rootCache = rt.search.byRoot.get(viewRoot);

    if (!rootCache) return [];
    const viewChildren = view.read.children();
    let matches: readonly IndexedSearchMatch[];

    if (viewChildren === rootCache.children) {
      ({ matches } = rootCache);
    } else if (
      !rt.search.fromDraft &&
      rt.search.compiled &&
      !isDocumentView(view) &&
      isAuthoredPreview(view) &&
      rootCache.children === rt.readCommittedChildren(viewRoot)
    ) {
      if (rt.projectedViewCacheCompiled !== rt.search.compiled) {
        rt.projectedViewCache = new WeakMap();
        rt.projectedViewCacheCompiled = rt.search.compiled;
      }
      let projected = rt.projectedViewCache.get(viewChildren);

      if (!projected) {
        const ranges = NodeApi.findTextRanges(
          {
            children: () => viewChildren,
            nodes: view.read.nodes,
            schema: view.read.schema,
          },
          rt.search.compiled,
          { caseSensitive: rt.search.options.caseSensitive }
        );

        projected = ranges.map((range, i) =>
          freezeMatch(`proj:${viewRoot}:${i}`, stampRoot(range, viewRoot))
        );
        rt.projectedViewCache.set(viewChildren, projected);
      }
      matches = projected;
    } else {
      return [];
    }

    const active = getMatchAt(rt.search, rt.currentActiveIndex);
    const getAttributes = readOpts?.attributes ?? defaultFindAttributes;
    const decorations: Decoration[] = [];

    for (
      let index = firstNotBefore(matches, (match) =>
        PathApi.isBefore(match.range.anchor.path, path)
      );
      index < matches.length &&
      PathApi.equals(matches[index].range.anchor.path, path);
      index += 1
    ) {
      const match = matches[index];
      const isActive = sameMatch(match, active ?? undefined);

      decorations.push({
        attributes: getAttributes(match, isActive),
        key: match.id,
        range: match.range,
      });
    }

    return decorations;
  };

  const handleCommit = (commit: EditorCommit) => {
    if (rt.destroyed) return;
    rt.txDraft = null;
    const replaceAfterPoint =
      rt.pendingReplaceAfter &&
      commit.annotations[findReplaceToken.key] === rt.pendingReplaceAfter.token
        ? rt.pendingReplaceAfter.anchor.resolve()
        : null;

    rt.releasePendingReplaceAfter();

    if (rt.search && !rt.search.query) {
      for (const root of commit.changes.deleteRoots) {
        rt.search.byRoot.delete(root);
        rt.search.activeRoots.delete(root);
      }
    }

    if (rt.search?.query) {
      const schemaCurrent =
        rt.search.schema === rt.editor.read.schema.identity();

      if (
        !schemaCurrent ||
        rt.search.failed ||
        rt.search.fromDraft ||
        !rt.search.compiled
      ) {
        indexer.publish(
          rt.search.query,
          rt.search.options,
          true,
          replaceAfterPoint
        );
      } else {
        const changedRangeCount = new Map<RootKey, number>();

        commit.changes.iterChangedRanges((root) => {
          const key = root ?? MAIN_ROOT_KEY;

          changedRangeCount.set(key, (changedRangeCount.get(key) ?? 0) + 1);
        });
        const changedRoots = new Set<RootKey>(changedRangeCount.keys());

        for (const root of commit.changes.createRoots) {
          changedRoots.add(root);
        }
        for (const root of commit.changes.deleteRoots) {
          changedRoots.add(root);
        }

        if (changedRoots.size > 0) {
          const pendingUpdates: Array<
            readonly [RootKey, RootSearchCache | null]
          > = [];
          const pendingShifts: Array<
            readonly [RootKey, Readonly<{ delta: number; from: number }>]
          > = [];
          const changedKeys = new Map<RootKey, Set<NodeKey>>();
          let anyMatchesChanged = false;
          let needsOwnerRefresh =
            commit.changes.createRoots.size > 0 ||
            commit.changes.deleteRoots.size > 0;
          let failed = false;

          for (const root of changedRoots) {
            if (
              root !== MAIN_ROOT_KEY &&
              commit.changes.deleteRoots.has(root)
            ) {
              const prev = rt.search.byRoot.get(root);

              if (prev) {
                if (prev.matches.length > 0) {
                  anyMatchesChanged = true;
                  for (const key of prev.anchorKeys) {
                    addRootKey(changedKeys, root, key);
                  }
                }
                pendingUpdates.push([root, null]);
              }
              continue;
            }

            const prevCache = rt.search.byRoot.get(root);
            const nextChildren = rt.readDraftChildren(root);

            if (prevCache && nextChildren === prevCache.children) continue;

            let hintRange: readonly [number, number] | null = null;

            if (
              prevCache &&
              (root !== MAIN_ROOT_KEY ||
                commit.before.children === prevCache.children) &&
              changedRangeCount.get(root) === 1
            ) {
              const topRanges = commit.changed.topLevelRanges(
                root === MAIN_ROOT_KEY ? undefined : root
              );

              if (topRanges.length === 1) {
                [hintRange] = topRanges;
              }
            }

            const updated = indexer.updateRootCache(
              root,
              prevCache,
              nextChildren,
              rt.search.compiled,
              rt.search.options,
              changedKeys,
              hintRange
            );

            if (!updated) {
              failed = true;
              break;
            }
            pendingUpdates.push([root, updated.cache]);
            if (updated.shift) pendingShifts.push([root, updated.shift]);
            if (updated.matchesChanged) anyMatchesChanged = true;
            if (updated.touchedOwners) needsOwnerRefresh = true;
          }

          if (failed) {
            indexer.publish(
              rt.search.query,
              rt.search.options,
              true,
              replaceAfterPoint
            );
          } else {
            const nextOwners = needsOwnerRefresh
              ? matcher.readOwnerGraph()
              : rt.search.owners;
            const activeRoots = new Set(rt.search.activeRoots);
            const byRoot = new Map(rt.search.byRoot);

            for (const [root, cache] of pendingUpdates) {
              if (cache === null) {
                byRoot.delete(root);
                activeRoots.delete(root);
              } else {
                byRoot.set(root, cache);
                if (cache.matches.length > 0) activeRoots.add(root);
                else activeRoots.delete(root);
              }
            }
            if (!needsOwnerRefresh) {
              for (const [parentRoot, shift] of pendingShifts) {
                recordParentShift(
                  nextOwners,
                  parentRoot,
                  shift.from,
                  shift.delta
                );
              }
            }
            const built =
              !anyMatchesChanged && !needsOwnerRefresh
                ? {
                    byRootSegments: rt.search.byRootSegments,
                    count: rt.search.count,
                    segments: rt.search.segments,
                  }
                : buildSegments(byRoot, activeRoots, nextOwners);
            const segmentsChanged = !sameSegments(
              rt.search.segments,
              built.segments
            );
            const matchesChanged = anyMatchesChanged || segmentsChanged;

            const currentSearch = rt.search;

            rt.batchNotify(() => {
              rt.foreign.reorder();
              indexer.settle(
                {
                  ...currentSearch,
                  activeRoots,
                  byRoot,
                  byRootSegments: built.byRootSegments,
                  count: built.count,
                  fromDraft: false,
                  mergedMatches: matchesChanged
                    ? null
                    : currentSearch.mergedMatches,
                  owners: nextOwners,
                  segments: built.segments,
                },
                {
                  changedKeys,
                  error: null,
                  followActive: true,
                  matchesChanged,
                  replaceAfterPoint,
                }
              );
            });
          }
        }
      }
    }

    if (rt.heldAllRoots) {
      rt.heldAllRoots = false;
      rt.heldByRoot.clear();
      rt.sendAllRoots();
    } else if (rt.heldByRoot.size > 0) {
      const entries = [...rt.heldByRoot];

      rt.heldByRoot.clear();
      for (const [root, entry] of entries) {
        if (entry.children === rt.readCommittedChildren(root)) {
          rt.sendToRoot(root, entry.keys === 'all' ? 'all' : [...entry.keys]);
        } else if (!rt.search?.query) {
          rt.sendToRoot(root, 'all');
        }
      }
    }
  };

  const resolveWriteView = (
    opts?: SearchControllerReplaceOptions
  ): Editor | null => {
    const baseView = opts?.view ?? rt.editor;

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
      : rt.editor.subscribeCommit(handleCommit);

  const destroy = () => {
    if (rt.destroyed) return;
    rt.destroyed = true;
    unsubscribeCommit?.();
    rt.foreign.destroy();
    rt.releaseAnchored();
    rt.releasePendingReplaceAfter();
    rt.releasePendingSkipAdvance();
    rt.txDraft = null;
    rt.projectedViewCache = new WeakMap();
    rt.projectedViewCacheCompiled = null;
    rt.refreshers.clear();
    rt.invalidationListeners.clear();
    rt.snapshotListeners.clear();
    rt.heldByRoot.clear();
    rt.heldAllRoots = false;
    unregisterGovernorPool?.();
    unregisterGovernorPool = null;
  };

  const resolveSearchSink = () =>
    getAttachedTelemetrySink(controller) ?? getAttachedTelemetrySink(rt.editor);

  const searchApi = (query: string, opts?: SearchOptions) =>
    runTelemetrySyncSpan(resolveSearchSink(), TelemetryOp.SearchQuery, () => {
      rt.txDraft = null;
      rt.releasePendingReplaceAfter();
      rt.releasePendingSkipAdvance();
      const normalized = normalizeSearchOptions(opts);

      if (
        !rt.search ||
        query !== rt.search.query ||
        !sameSearchOptions(normalized, rt.search.options) ||
        rt.search.failed ||
        rt.search.fromDraft ||
        rt.search.schema !== rt.editor.read.schema.identity() ||
        getActiveEditorTransaction(rt.editor) !== null
      ) {
        rt.batchNotify(() => {
          indexer.publish(query, normalized, false);
          const failed = rt.search?.failed ?? false;

          rt.foreign.query(query, normalized, failed);
          if (
            !failed &&
            query !== '' &&
            (rt.search?.count ?? 0) === 0 &&
            rt.foreign.matches().length > 0
          ) {
            rt.foreign.setActiveForeignIndex(0);
          } else {
            rt.foreign.setActiveForeignIndex(-1);
          }
        });
      }

      rt.notifySnapshotIfChanged();
    });

  const controller: SearchController = Object.freeze({
    clear: () => {
      rt.foreign.clear();
      searchApi('');
    },
    destroy,
    foreignMatches: () => rt.foreign.matches(),
    handleCommit,
    matchAt: (point: Point): SearchMatchLocation | null => {
      if (!rt.search || rt.search.failed || rt.search.count === 0) return null;
      const root = rootOfPoint(point);
      const cache = rt.search.byRoot.get(root);

      if (!cache || cache.matches.length === 0) return null;

      const localIndex = firstNotBefore(
        cache.matches,
        (match) => PointApi.compare(RangeApi.end(match.range), point) < 0
      );
      const match = cache.matches[localIndex];

      if (!match) return null;
      if (
        PointApi.compare(RangeApi.start(match.range), point) > 0 ||
        PointApi.compare(point, RangeApi.end(match.range)) > 0
      ) {
        return null;
      }
      const index = getGlobalIndexOf(rt.search, root, localIndex);

      return index === -1 ? null : { index, match };
    },
    matches: (
      opts?: Readonly<{ root?: RootKey }>
    ): readonly IndexedSearchMatch[] => {
      if (!rt.search || rt.search.failed || rt.search.count === 0) {
        return EMPTY_INDEXED_MATCHES;
      }
      if (opts?.root !== undefined) {
        return (
          rt.search.byRoot.get(opts.root)?.matches ?? EMPTY_INDEXED_MATCHES
        );
      }

      return materializeMatches(rt.search);
    },
    move: (delta: -1 | 1) => {
      if (!rt.search || rt.search.failed) return;
      const docCount = rt.search.count;
      const foreignCount = rt.foreign.matches().length;
      const totalCount = docCount + foreignCount;

      if (totalCount === 0) return;

      const currentForeign = rt.foreign.state().activeForeignIndex;
      const currentGlobal =
        rt.currentActiveIndex >= 0
          ? rt.currentActiveIndex
          : currentForeign >= 0
            ? docCount + currentForeign
            : 0;
      const nextGlobal = (currentGlobal + delta + totalCount) % totalCount;

      if (nextGlobal < docCount) {
        rt.foreign.setActiveForeignIndex(-1);
        indexer.setActiveIndexInternal(nextGlobal);
      } else {
        if (rt.currentActiveIndex !== -1) {
          const prevActive = getMatchAt(rt.search, rt.currentActiveIndex);

          rt.currentActiveIndex = -1;
          rt.releaseAnchored();
          if (prevActive) {
            const root = rootOfPoint(prevActive.range.anchor);

            rt.sendToRoot(root, 'all');
          }
        }
        rt.foreign.setActiveForeignIndex(nextGlobal - docCount);
        rt.currentVersion += 1;
        rt.notifySnapshotIfChanged();
      }
    },
    observeDecorations,
    readDecorations,
    registerForeignSource: (source) => rt.foreign.register(source),
    replace: (
      replacement: string,
      opts?: SearchControllerReplaceOptions
    ): boolean =>
      runTelemetrySyncSpan(
        resolveSearchSink(),
        TelemetryOp.SearchReplace,
        () => {
          const targetView = resolveWriteView(opts);

          if (!targetView) return false;
          const activeTx = getActiveEditorTransaction(targetView);

          if (activeTx) {
            return replacer.replaceInTx(
              targetView,
              activeTx,
              replacement,
              opts
            );
          }
          let result = false;

          targetView.update((tx) => {
            result = replacer.replaceInTx(targetView, tx, replacement, opts);
          });

          return result;
        }
      ),
    replaceAll: (
      replacement: string,
      opts?: SearchControllerReplaceOptions
    ): number =>
      runTelemetrySyncSpan(
        resolveSearchSink(),
        TelemetryOp.SearchReplace,
        () => {
          const targetView = resolveWriteView(opts);

          if (!targetView) return 0;
          const activeTx = getActiveEditorTransaction(targetView);

          if (activeTx) {
            return replacer.replaceAllInTx(
              targetView,
              activeTx,
              replacement,
              opts
            );
          }
          let replaced = 0;

          targetView.update((tx) => {
            replaced = replacer.replaceAllInTx(
              targetView,
              tx,
              replacement,
              opts
            );
          });

          return replaced;
        }
      ),
    replaceAllInTx: replacer.replaceAllInTx,
    replaceForeignMatch: (id: string, replacement: string): boolean =>
      rt.foreign.replace(id, replacement),
    replaceInTx: replacer.replaceInTx,
    revealForeignMatch: (id: string): boolean => rt.foreign.reveal(id),
    search: searchApi,
    select: (opts?: Readonly<{ view?: Editor }>): boolean => {
      const targetView = opts?.view ?? rt.editor;
      const activeTx = getActiveEditorTransaction(targetView);

      if (activeTx) {
        return replacer.selectInTx(targetView, activeTx);
      }
      let selected = false;

      targetView.update((tx) => {
        selected = replacer.selectInTx(targetView, tx);
      });

      return selected;
    },
    selectInTx: replacer.selectInTx,
    setActiveIndex: (index: number): boolean => {
      const docCount = rt.search && !rt.search.failed ? rt.search.count : 0;
      const foreignCount = rt.foreign.matches().length;

      if (index >= 0 && index < docCount) {
        rt.foreign.setActiveForeignIndex(-1);
        return indexer.setActiveIndexInternal(index);
      }
      if (index >= docCount && index < docCount + foreignCount) {
        if (rt.currentActiveIndex !== -1 && rt.search) {
          const prevActive = getMatchAt(rt.search, rt.currentActiveIndex);

          rt.currentActiveIndex = -1;
          rt.releaseAnchored();
          if (prevActive) {
            rt.sendToRoot(rootOfPoint(prevActive.range.anchor), 'all');
          }
        }
        rt.foreign.setActiveForeignIndex(index - docCount);
        rt.currentVersion += 1;
        rt.notifySnapshotIfChanged();
        return true;
      }

      return indexer.setActiveIndexInternal(index);
    },
    snapshot: (): SearchControllerSnapshot => rt.cachedSnapshot,
    subscribe: (listener: (snapshot: SearchControllerSnapshot) => void) => {
      rt.snapshotListeners.add(listener);

      return () => {
        rt.snapshotListeners.delete(listener);
      };
    },
  });

  CONTROLLER_BRIDGES.set(
    controller,
    Object.freeze({
      editor: rt.editor,
      handleCommit,
      observeDecorations,
      readDecorations,
      replaceAllInTx: replacer.replaceAllInTx,
      replaceInTx: replacer.replaceInTx,
      selectInTx: replacer.selectInTx,
      subscribeInvalidation: (listener) => {
        rt.invalidationListeners.add(listener);

        return () => {
          rt.invalidationListeners.delete(listener);
        };
      },
    })
  );

  registerTelemetryHost(controller);
  registerMemoryGovernorHost(controller, {
    attach: (governor) => {
      nextSearchPoolSeq += 1;
      const poolId = `search:${nextSearchPoolSeq}`;
      const estimatePinnedBytes = (): number => {
        if (!rt.search) return 0;
        let bytes = 0;

        for (const rootCache of rt.search.byRoot.values()) {
          bytes += 128 + rootCache.matches.length * 160;
        }

        return bytes;
      };
      const estimateDisposableBytes = (): number =>
        rt.search?.mergedMatches ? rt.search.mergedMatches.length * 96 : 0;

      const unregister = governor.registerPool({
        evictBytes: (targetBytes) => {
          if (targetBytes <= 0) return 0;
          const disposable = estimateDisposableBytes();

          if (rt.search) {
            rt.search.mergedMatches = null;
          }
          rt.projectedViewCache = new WeakMap();
          rt.projectedViewCacheCompiled = null;

          return disposable;
        },
        id: poolId,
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
