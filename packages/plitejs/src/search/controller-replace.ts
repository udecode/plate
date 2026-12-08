import { hasNonWritableAt } from '../core/non-writable';
import {
  afterActiveTransactionEnds,
  getActiveEditorTransaction,
  isEditorDryRun,
} from '../core/public-state';
import type {
  Descendant,
  Editor,
  EditorCoreUpdateTransaction,
  NodeKey,
  Point,
  Range,
  RootKey,
} from '../index';
import { ElementApi, RangeApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  buildSegments,
  EMPTY_INDEXED_MATCHES,
  isRangeContentAndNonVoid,
  isValidRangeInChildren,
  type OwnerGraph,
  type RootSearchCache,
  sameMatch,
} from './controller-helpers';
import type { ControllerIndexer } from './controller-index';
import type { ControllerMatcher } from './controller-match';
import {
  type CompiledFindRunner,
  type ControllerRuntime,
  findReplaceToken,
  type FoundRanges,
  getMatchAt,
  getMatchEntryAt,
  HISTORY_TAGS,
  resolveActiveIndex,
  type SearchState,
  type TxDraftState,
} from './controller-state';
import {
  applyPreserveCase,
  type CachedRunSegment,
  type CompiledQueryInternal,
  compileSearchQuery,
  expandCaptureTemplate,
  getCompiledQueryInternal,
  isWholeWordMatch,
  resolveRangeRunMatch,
  toFindTextRangesQuery,
  toStickyRegExp,
} from './query';
import type { SearchReplaceOptions } from './types';

export const createControllerReplacer = (
  rt: ControllerRuntime,
  matcher: ControllerMatcher,
  indexer: ControllerIndexer
) => {
  const hasUncommittedDraftChanges = (owners: OwnerGraph): boolean => {
    if (indexer.hasDraftRootDelta(owners)) return true;
    const allRoots: RootKey[] = [MAIN_ROOT_KEY, ...owners.order];

    for (const root of allRoots) {
      if (rt.readDraftChildren(root) !== rt.readCommittedChildren(root)) {
        return true;
      }
    }

    return false;
  };

  const computeTxDraft = (
    activeTx: object,
    baseSearch: SearchState,
    baseActiveIndex: number,
    replaceAfterPoint: Point | null
  ): TxDraftState | null => {
    const owners = matcher.readOwnerGraph();
    const allRoots: RootKey[] = [MAIN_ROOT_KEY, ...owners.order];
    const byRoot = new Map<RootKey, RootSearchCache>();
    const activeRoots = new Set<RootKey>();
    const ignoredChangedKeys = new Map<RootKey, Set<NodeKey>>();

    let internal: CompiledQueryInternal | null = null;
    let compiled: CompiledFindRunner | null = null;

    try {
      const compiledHandle = compileSearchQuery(
        baseSearch.query,
        baseSearch.options
      );

      internal = getCompiledQueryInternal(compiledHandle);
      compiled = toFindTextRangesQuery(internal);
    } catch {
      return null;
    }
    if (!compiled) return null;

    for (const root of allRoots) {
      const children = rt.readDraftChildren(root);
      const prevCache = baseSearch.byRoot.get(root);

      if (
        prevCache &&
        prevCache.children === children &&
        baseSearch.schema === rt.editor.read.schema.identity()
      ) {
        if (prevCache.matches.length > 0) activeRoots.add(root);
        byRoot.set(root, prevCache);
        continue;
      }
      let found: FoundRanges;

      try {
        found = matcher.findIn(root, children, compiled, baseSearch.options);
      } catch {
        return null;
      }
      const nextRoot = matcher.toMatches(
        root,
        found,
        prevCache?.matches ?? EMPTY_INDEXED_MATCHES,
        prevCache?.anchorKeys ?? [],
        prevCache?.children,
        children,
        ignoredChangedKeys
      );

      if (nextRoot.matches.length > 0) activeRoots.add(root);
      byRoot.set(root, {
        anchorKeys: nextRoot.anchorKeys,
        children,
        matches: nextRoot.matches,
      });
    }

    const built = buildSegments(byRoot, activeRoots, owners);
    const draftSearch: SearchState = {
      activeRoots,
      byRoot,
      byRootSegments: built.byRootSegments,
      compiled,
      count: built.count,
      failed: false,
      fromDraft: true,
      internal,
      mergedMatches: null,
      options: baseSearch.options,
      owners,
      query: baseSearch.query,
      schema: rt.editor.read.schema.identity(),
      segments: built.segments,
    };

    let nextActiveIndex = -1;

    if (draftSearch.count > 0) {
      if (replaceAfterPoint !== null) {
        nextActiveIndex = resolveActiveIndex(
          draftSearch,
          replaceAfterPoint,
          'after-start'
        );
      } else {
        const stored = getMatchAt(baseSearch, baseActiveIndex);
        const primaryRange =
          baseSearch === rt.search &&
          rt.anchored !== null &&
          sameMatch(stored ?? undefined, rt.anchored.match)
            ? rt.anchored.anchor.resolve()
            : null;

        if (primaryRange !== null) {
          nextActiveIndex = resolveActiveIndex(
            draftSearch,
            RangeApi.start(primaryRange),
            'after-end'
          );
        } else {
          nextActiveIndex = Math.max(0, baseActiveIndex) % draftSearch.count;
        }
      }
    }

    const nextDraft: TxDraftState = {
      activeIndex: nextActiveIndex,
      search: draftSearch,
      tx: activeTx,
    };

    rt.txDraft = nextDraft;

    return nextDraft;
  };

  const ensureFreshForUpdate = (
    opts?: Readonly<{
      consumeReplaceAfter?: boolean;
      rootsToCheck?: Iterable<RootKey>;
    }>
  ): Readonly<{
    activeIndex: number;
    isDraft: boolean;
    search: SearchState;
  }> | null => {
    if (!rt.search || !rt.search.query || rt.search.failed) return null;
    const activeTx = getActiveEditorTransaction(rt.editor);
    const consumeReplaceAfter = opts?.consumeReplaceAfter ?? true;

    if (rt.txDraft && rt.txDraft.tx !== activeTx) {
      rt.txDraft = null;
    }

    let replaceAfterPoint: Point | null = null;

    if (rt.pendingReplaceAfter) {
      if (activeTx && rt.pendingReplaceAfter.tx === activeTx) {
        replaceAfterPoint = rt.pendingReplaceAfter.anchor.resolve();
        if (consumeReplaceAfter) rt.releasePendingReplaceAfter();
      } else {
        rt.releasePendingReplaceAfter();
      }
    }

    const baseSearch =
      activeTx && rt.txDraft && rt.txDraft.tx === activeTx
        ? rt.txDraft.search
        : rt.search;
    const baseActiveIndex =
      activeTx && rt.txDraft && rt.txDraft.tx === activeTx
        ? rt.txDraft.activeIndex
        : rt.currentActiveIndex;

    let stale =
      replaceAfterPoint !== null ||
      baseSearch.schema !== rt.editor.read.schema.identity() ||
      indexer.hasDraftRootDelta(baseSearch.owners) ||
      (baseSearch === rt.search && rt.search.fromDraft);

    if (!stale) {
      const targetRoots = opts?.rootsToCheck ?? [
        MAIN_ROOT_KEY,
        ...baseSearch.owners.order,
      ];

      for (const root of targetRoots) {
        const cached = baseSearch.byRoot.get(root);

        if (!cached || rt.readDraftChildren(root) !== cached.children) {
          stale = true;
          break;
        }
      }
    }

    if (!stale) {
      if (baseSearch.failed || baseSearch.count === 0) return null;

      return {
        activeIndex: baseActiveIndex,
        isDraft: baseSearch !== rt.search,
        search: baseSearch,
      };
    }

    if (
      activeTx &&
      (replaceAfterPoint !== null ||
        hasUncommittedDraftChanges(baseSearch.owners))
    ) {
      const nextDraft = computeTxDraft(
        activeTx,
        baseSearch,
        baseActiveIndex,
        replaceAfterPoint
      );

      if (!nextDraft || nextDraft.search.count === 0) return null;

      return {
        activeIndex: nextDraft.activeIndex,
        isDraft: true,
        search: nextDraft.search,
      };
    }

    rt.txDraft = null;
    indexer.publish(
      rt.search.query,
      rt.search.options,
      true,
      replaceAfterPoint
    );
    if (!rt.search || rt.search.failed || rt.search.count === 0) return null;

    return {
      activeIndex: rt.currentActiveIndex,
      isDraft: false,
      search: rt.search,
    };
  };

  const isReplaceableRange = (
    tx: EditorCoreUpdateTransaction,
    matchRoot: RootKey,
    range: Range
  ): boolean => {
    const children = rt.readDraftChildren(matchRoot);

    if (!isValidRangeInChildren(children, range)) return false;
    const nonWritable = rt.inRoot(matchRoot, () =>
      hasNonWritableAt(rt.editor, range)
    );

    if (nonWritable) return false;

    return rt.inRoot(matchRoot, () =>
      isRangeContentAndNonVoid(
        children,
        range,
        (node) => tx.nodes.isContent(node),
        (node) => ElementApi.isElement(node) && tx.schema.isVoid(node)
      )
    );
  };

  const resolveMatchReplacement = (
    tx: EditorCoreUpdateTransaction,
    activeSearch: SearchState,
    matchRoot: RootKey,
    rootChildren: readonly Descendant[],
    range: Range,
    template: string,
    opts: SearchReplaceOptions | undefined,
    stickyRegexp: RegExp | null,
    runCache?: Map<string, readonly CachedRunSegment[]>
  ): Readonly<{ matchedText: string; replacement: string }> | null => {
    const runMatch = rt.inRoot(matchRoot, () =>
      resolveRangeRunMatch(tx.schema, rootChildren, range, runCache)
    );

    if (!runMatch) return null;

    let resolvedText = template;
    let hasDynamicCapture = false;

    if (opts?.expandCaptures && activeSearch.options.regexp && stickyRegexp) {
      stickyRegexp.lastIndex = runMatch.runStart;
      const exec = stickyRegexp.exec(runMatch.runText);
      const expectedLength = runMatch.runEnd - runMatch.runStart;

      if (
        !exec ||
        exec.index !== runMatch.runStart ||
        exec[0].length !== expectedLength ||
        (activeSearch.options.wholeWord &&
          !isWholeWordMatch(
            runMatch.runText,
            runMatch.runStart,
            runMatch.runEnd
          ))
      ) {
        return null;
      }
      const expanded = expandCaptureTemplate(
        template,
        exec[0] ?? '',
        exec.slice(1),
        exec.groups
      );

      ({ hasDynamicCapture, text: resolvedText } = expanded);
    }

    if (opts?.preserveCase && !hasDynamicCapture) {
      resolvedText = applyPreserveCase(runMatch.matchedText, resolvedText);
    }

    return {
      matchedText: runMatch.matchedText,
      replacement: resolvedText,
    };
  };

  const applySingleReplacement = (
    tx: EditorCoreUpdateTransaction,
    matchRoot: RootKey,
    range: Range,
    replacement: string
  ): boolean => {
    const beforeChildren = rt.readDraftChildren(matchRoot);
    const activeTx = getActiveEditorTransaction(rt.editor) ?? tx;

    rt.inRoot(matchRoot, () => {
      if (replacement.length === 0) {
        activeTx.text.delete({ at: range });
      } else {
        activeTx.text.insert(replacement, { at: range });
      }
    });

    return rt.readDraftChildren(matchRoot) !== beforeChildren;
  };

  const selectInTx = (
    _view: Editor,
    tx: EditorCoreUpdateTransaction
  ): boolean => {
    const activeTx = getActiveEditorTransaction(rt.editor);
    const activeSearch =
      activeTx && rt.txDraft && rt.txDraft.tx === activeTx
        ? rt.txDraft.search
        : rt.search;
    const activeIndex =
      activeTx && rt.txDraft && rt.txDraft.tx === activeTx
        ? rt.txDraft.activeIndex
        : rt.currentActiveIndex;
    const current = getMatchEntryAt(activeSearch, activeIndex);
    const resolved = rt.search?.query
      ? ensureFreshForUpdate({
          consumeReplaceAfter: false,
          rootsToCheck: current ? [current.root] : undefined,
        })
      : null;
    const entry = resolved
      ? getMatchEntryAt(resolved.search, resolved.activeIndex)
      : null;

    if (!entry) return false;
    const targetChildren = rt.readDraftChildren(entry.root);

    if (!isValidRangeInChildren(targetChildren, entry.match.range)) {
      return false;
    }
    const targetTx = activeTx ?? tx;

    rt.inRoot(entry.root, () => {
      targetTx.selection.set(entry.match.range);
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
    const activeTx = getActiveEditorTransaction(rt.editor) ?? tx;

    const advanceSkipped = () => {
      if (resolved.search.count <= 1) return;
      const nextIndex = (resolved.activeIndex + 1) % resolved.search.count;
      const nextEntry = getMatchEntryAt(resolved.search, nextIndex);

      if (!nextEntry) return;
      rt.txDraft = {
        activeIndex: nextIndex,
        search: resolved.search,
        tx: activeTx,
      };
      rt.releasePendingSkipAdvance();
      rt.nextSkipToken += 1;
      const skipToken = rt.nextSkipToken;
      const skipAnchor = rt.inRoot(nextEntry.root, () =>
        rt.editor.anchor(RangeApi.start(nextEntry.match.range), {
          association: 'forward',
          deletion: 'nearest',
        })
      );

      rt.pendingSkipAdvance = { anchor: skipAnchor, token: skipToken };
      const applySkipAfterTx = () => {
        if (
          isEditorDryRun(rt.editor) ||
          rt.pendingSkipAdvance?.token !== skipToken
        ) {
          return;
        }
        const targetPoint = rt.pendingSkipAdvance.anchor.resolve();

        rt.releasePendingSkipAdvance();
        if (!rt.search || rt.search.failed || rt.search.count === 0) return;
        const resolvedIndex = targetPoint
          ? resolveActiveIndex(rt.search, targetPoint, 'after-start')
          : nextIndex % rt.search.count;

        indexer.setActiveIndexInternal(resolvedIndex);
      };

      if (!afterActiveTransactionEnds(rt.editor, applySkipAfterTx)) {
        applySkipAfterTx();
      }
    };

    if (!isReplaceableRange(tx, entry.root, entry.match.range)) {
      advanceSkipped();

      return false;
    }

    const { internal } = resolved.search;
    const stickyRegexp =
      opts?.expandCaptures &&
      resolved.search.options.regexp &&
      internal?.captureSource !== null &&
      internal?.captureFlags !== null &&
      internal
        ? toStickyRegExp(internal.captureSource, internal.captureFlags)
        : null;
    const resolvedReplacement = resolveMatchReplacement(
      tx,
      resolved.search,
      entry.root,
      rt.readDraftChildren(entry.root),
      entry.match.range,
      replacement,
      opts,
      stickyRegexp
    );

    if (
      !resolvedReplacement ||
      resolvedReplacement.matchedText === resolvedReplacement.replacement
    ) {
      advanceSkipped();

      return false;
    }

    rt.releasePendingReplaceAfter();
    rt.releasePendingSkipAdvance();
    const endPoint = RangeApi.end(entry.match.range);
    const afterAnchor = rt.inRoot(entry.root, () =>
      rt.editor.anchor(endPoint, {
        association: 'forward',
        deletion: 'nearest',
      })
    );

    try {
      const mutated = applySingleReplacement(
        tx,
        entry.root,
        entry.match.range,
        resolvedReplacement.replacement
      );

      if (!mutated) {
        afterAnchor.release();

        return false;
      }
      if (!HISTORY_TAGS.some((tag) => activeTx.tags.has(tag))) {
        activeTx.tags.add('history-isolate');
      }
      rt.nextReplaceToken += 1;
      const replaceToken = rt.nextReplaceToken;

      activeTx.annotations.set(findReplaceToken, replaceToken);
      rt.pendingReplaceAfter = {
        anchor: afterAnchor,
        root: entry.root,
        token: replaceToken,
        tx: activeTx,
      };

      return true;
    } catch (error) {
      afterAnchor.release();
      rt.releasePendingReplaceAfter();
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

    const { internal } = resolved.search;
    const stickyRegexp =
      opts?.expandCaptures &&
      resolved.search.options.regexp &&
      internal?.captureSource !== null &&
      internal?.captureFlags !== null &&
      internal
        ? toStickyRegExp(internal.captureSource, internal.captureFlags)
        : null;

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
      const rootChildren = rt.readDraftChildren(seg.root);
      let runCache = runCaches.get(seg.root);

      if (!runCache) {
        runCache = new Map();
        runCaches.set(seg.root, runCache);
      }
      for (let i = seg.localStart; i < seg.localEnd; i += 1) {
        const match = cache.matches[i];

        if (!isReplaceableRange(tx, seg.root, match.range)) continue;
        const resolvedReplacement = resolveMatchReplacement(
          tx,
          resolved.search,
          seg.root,
          rootChildren,
          match.range,
          replacement,
          opts,
          stickyRegexp,
          runCache
        );

        if (
          !resolvedReplacement ||
          resolvedReplacement.matchedText === resolvedReplacement.replacement
        ) {
          continue;
        }
        let list = batchByRoot.get(seg.root);

        if (!list) {
          list = [];
          batchByRoot.set(seg.root, list);
        }
        list.push({
          range: match.range,
          text: resolvedReplacement.replacement,
        });
        totalEligible += 1;
      }
    }

    if (totalEligible === 0) return 0;

    const activeTx = getActiveEditorTransaction(rt.editor) ?? tx;

    if (!HISTORY_TAGS.some((tag) => activeTx.tags.has(tag))) {
      activeTx.tags.add('history-isolate');
    }

    rt.releasePendingReplaceAfter();
    rt.releasePendingSkipAdvance();
    let replaced = 0;

    for (const [root, items] of batchByRoot) {
      for (let i = items.length - 1; i >= 0; i -= 1) {
        const item = items[i];

        if (!isReplaceableRange(tx, root, item.range)) continue;
        if (applySingleReplacement(tx, root, item.range, item.text)) {
          replaced += 1;
        }
      }
    }

    return replaced;
  };

  return {
    applySingleReplacement,
    computeTxDraft,
    ensureFreshForUpdate,
    hasUncommittedDraftChanges,
    isReplaceableRange,
    replaceAllInTx,
    replaceInTx,
    resolveMatchReplacement,
    selectInTx,
  };
};
