import { readAuthoredView } from '../core/authored-runtime';
import { isDocumentView } from '../core/document-view-read';
import {
  withEditorUpdateRootScope,
  withTransactionSpecDraftRead,
} from '../core/public-state';
import type {
  Anchor,
  Decoration,
  DecorationAttributes,
  DecorationRefresh,
  Descendant,
  Editor,
  EditorCanonicalUpdateTag,
  EditorCommit,
  EditorCoreUpdateTransaction,
  EditorSchemaIdentity,
  NodeEntry,
  NodeKey,
  Point,
  Range,
  RootKey,
} from '../index';
import { defineUpdateAnnotation, PointApi, RangeApi } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  buildRootChain,
  compareReadingOrderPoint,
  EMPTY_INDEXED_MATCHES,
  firstNotBefore,
  type OwnerGraph,
  rootOfMatch,
  rootOfPoint,
  type RootSearchCache,
  type RootSegment,
} from './controller-helpers';
import {
  type ForeignSearchManager,
  createForeignSearchManager,
} from './foreign-sources';
import {
  type CompiledQueryInternal,
  DEFAULT_SEARCH_OPTIONS,
  type NormalizedSearchOptions,
} from './query';
import type {
  IndexedSearchMatch,
  SearchActiveEntry,
  SearchController,
  SearchControllerSnapshot,
  SearchReplaceOptions,
} from './types';

export type CompiledFindRunner =
  | RegExp
  | string
  | ((text: string) => ReadonlyArray<Readonly<{ end: number; start: number }>>);

export type SearchState = {
  readonly activeRoots: Set<RootKey>;
  readonly byRoot: Map<RootKey, RootSearchCache>;
  readonly byRootSegments: ReadonlyMap<RootKey, readonly RootSegment[]>;
  readonly compiled: CompiledFindRunner | null;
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

export type FoundRanges = Readonly<{
  keys: ReadonlyArray<NodeKey | null>;
  ranges: readonly Range[];
}>;

type HeldRootRefresh = Readonly<{
  children: readonly Descendant[];
  keys: Set<NodeKey> | 'all';
}>;

type ActiveAnchor = Readonly<{
  anchor: Anchor<Range>;
  fallbacks: ReadonlyArray<Anchor<Point>>;
  match: IndexedSearchMatch;
  rootOrder: number | null;
}>;

type PendingReplaceAfter = Readonly<{
  anchor: Anchor<Point>;
  root: RootKey;
  token: number;
  tx: object;
}>;

export type TxDraftState = Readonly<{
  activeIndex: number;
  search: SearchState;
  tx: object;
}>;

export type SearchDecorationReadOptions = Readonly<{
  attributes?: (
    match: IndexedSearchMatch,
    active: boolean
  ) => DecorationAttributes;
}>;

export type SearchControllerHostBridge = Readonly<{
  editor: Editor;
  handleCommit: (commit: EditorCommit) => void;
  observeDecorations: (
    view: Editor,
    refresh: (input: DecorationRefresh) => void
  ) => () => void;
  readDecorations: (
    view: Editor,
    entry: NodeEntry,
    options?: SearchDecorationReadOptions
  ) => readonly Decoration[];
  replaceAllInTx: (
    view: Editor,
    tx: EditorCoreUpdateTransaction,
    replacement: string,
    options?: SearchReplaceOptions
  ) => number;
  replaceInTx: (
    view: Editor,
    tx: EditorCoreUpdateTransaction,
    replacement: string,
    options?: SearchReplaceOptions
  ) => boolean;
  selectInTx: (view: Editor, tx: EditorCoreUpdateTransaction) => boolean;
  subscribeInvalidation: (
    listener: (
      event: Readonly<{
        nodeKeys: readonly NodeKey[] | 'all';
        root: RootKey;
      }>
    ) => void
  ) => () => void;
}>;

export const CONTROLLER_BRIDGES = new WeakMap<
  SearchController,
  SearchControllerHostBridge
>();

export const getSearchControllerBridge = (
  controller: SearchController
): SearchControllerHostBridge | null =>
  CONTROLLER_BRIDGES.get(controller) ?? null;

export const HISTORY_TAGS = [
  'history-isolate',
  'history-merge',
  'history-push',
  'history-skip',
] as const satisfies readonly EditorCanonicalUpdateTag[];

export const findReplaceToken = defineUpdateAnnotation<number>({
  key: 'find.replaceToken',
});

export const isAuthoredPreview = (view: Editor): boolean =>
  Boolean((isDocumentView(view) ? undefined : readAuthoredView(view))?.preview);

export const defaultFindAttributes = (
  match: IndexedSearchMatch,
  active: boolean
): DecorationAttributes => ({
  'data-find-active': active ? '' : undefined,
  'data-find-id': match.id,
  'data-find-match': '',
});

export const getMatchEntryAt = (
  search: SearchState | null,
  globalIndex: number
): Readonly<{
  anchorKey: NodeKey | null;
  match: IndexedSearchMatch;
  root: RootKey;
}> | null => {
  if (!search || globalIndex < 0 || globalIndex >= search.count) return null;
  const segIndex = firstNotBefore(
    search.segments,
    (seg) => seg.globalStart + (seg.localEnd - seg.localStart) <= globalIndex
  );
  const seg = search.segments[segIndex];

  if (!seg) return null;
  const cache = search.byRoot.get(seg.root);

  if (!cache) return null;
  const localIndex = seg.localStart + (globalIndex - seg.globalStart);
  const match = cache.matches[localIndex];

  if (!match) return null;

  return {
    anchorKey: cache.anchorKeys[localIndex] ?? null,
    match,
    root: seg.root,
  };
};

export const getMatchAt = (
  search: SearchState | null,
  globalIndex: number
): IndexedSearchMatch | null =>
  getMatchEntryAt(search, globalIndex)?.match ?? null;

export const getGlobalIndexOf = (
  search: SearchState,
  root: RootKey,
  localIndex: number
): number => {
  const list = search.byRootSegments.get(root);

  if (!list || list.length === 0) return -1;
  const segIndex = firstNotBefore(list, (seg) => seg.localEnd <= localIndex);
  const seg = list[segIndex];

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

  const isBefore = (match: IndexedSearchMatch): boolean => {
    if (mode === 'after-start') {
      return rootOfMatch(match) === startRoot
        ? PointApi.compare(RangeApi.start(match.range), start) < 0
        : compareReadingOrderPoint(
            RangeApi.start(match.range),
            start,
            search.owners
          ) < 0;
    }

    return rootOfMatch(match) === startRoot
      ? PointApi.compare(RangeApi.end(match.range), start) <= 0
      : compareReadingOrderPoint(
          RangeApi.start(match.range),
          start,
          search.owners
        ) <= 0;
  };

  const segIndex = firstNotBefore(search.segments, (seg) => {
    const cache = search.byRoot.get(seg.root);
    const lastMatch = cache?.matches[seg.localEnd - 1];

    return lastMatch !== undefined && isBefore(lastMatch);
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

    if (order !== undefined && order >= previousOrder) {
      return seg.globalStart;
    }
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

export type ControllerRuntime = {
  activateDocumentIndex: (index: number) => void;
  allocMatchId: (key: NodeKey | null) => string;
  anchored: ActiveAnchor | null;
  batchNotify: (fn: () => void) => void;
  buildSnapshot: () => SearchControllerSnapshot;
  cachedSnapshot: SearchControllerSnapshot;
  currentActiveIndex: number;
  currentError: Error | null;
  currentVersion: number;
  destroyed: boolean;
  readonly editor: Editor;
  foreign: ForeignSearchManager;
  heldAllRoots: boolean;
  readonly heldByRoot: Map<RootKey, HeldRootRefresh>;
  inRoot: <T>(root: RootKey, fn: () => T) => T;
  readonly invalidationListeners: Set<
    (
      event: Readonly<{
        nodeKeys: readonly NodeKey[] | 'all';
        root: RootKey;
      }>
    ) => void
  >;
  nextMatchSeq: number;
  nextReplaceToken: number;
  nextSkipToken: number;
  notifySnapshotIfChanged: () => void;
  pendingReplaceAfter: PendingReplaceAfter | null;
  pendingSkipAdvance: Readonly<{
    anchor: Anchor<Point>;
    token: number;
  }> | null;
  projectedViewCache: WeakMap<
    readonly Descendant[],
    readonly IndexedSearchMatch[]
  >;
  projectedViewCacheCompiled: CompiledFindRunner | null;
  queueHeld: (
    root: RootKey,
    children: readonly Descendant[],
    nodeKeys: ReadonlySet<NodeKey> | 'all'
  ) => void;
  readCommittedChildren: (root: RootKey) => readonly Descendant[];
  readDraftChildren: (root: RootKey) => readonly Descendant[];
  refreshRoots: (changedByRoot: ReadonlyMap<RootKey, Set<NodeKey>>) => void;
  readonly refreshers: Map<RootKey, Set<(input: DecorationRefresh) => void>>;
  releaseAnchored: () => void;
  releasePendingReplaceAfter: () => void;
  releasePendingSkipAdvance: () => void;
  search: SearchState | null;
  sendAllRoots: () => void;
  sendToRoot: (root: RootKey, nodeKeys: readonly NodeKey[] | 'all') => void;
  readonly snapshotListeners: Set<(snapshot: SearchControllerSnapshot) => void>;
  txDraft: TxDraftState | null;
};

export const createControllerRuntime = (editor: Editor): ControllerRuntime => {
  let suppressNotifyDepth = 0;
  let pendingNotify = false;
  let handleForeignChange = () => {};
  const foreign = createForeignSearchManager(editor, () => {
    handleForeignChange();
  });

  const rt: ControllerRuntime = {
    activateDocumentIndex: () => {},
    allocMatchId: () => '',
    anchored: null,
    batchNotify: (fn: () => void) => {
      suppressNotifyDepth += 1;
      try {
        fn();
      } finally {
        suppressNotifyDepth -= 1;
        if (suppressNotifyDepth === 0 && pendingNotify) {
          pendingNotify = false;
          rt.notifySnapshotIfChanged();
        }
      }
    },
    buildSnapshot: () =>
      Object.freeze({
        activeEntry: null,
        activeForeignMatch: null,
        activeIndex: -1,
        activeMatch: null,
        caseSensitive: false,
        count: 0,
        error: null,
        foreignCount: 0,
        query: '',
        regexp: false,
        totalCount: 0,
        version: 0,
        wholeWord: false,
      }),
    cachedSnapshot: Object.freeze({
      activeEntry: null,
      activeForeignMatch: null,
      activeIndex: -1,
      activeMatch: null,
      caseSensitive: false,
      count: 0,
      error: null,
      foreignCount: 0,
      query: '',
      regexp: false,
      totalCount: 0,
      version: 0,
      wholeWord: false,
    }),
    currentActiveIndex: -1,
    currentError: null,
    currentVersion: 0,
    destroyed: false,
    editor,
    foreign,
    heldAllRoots: false,
    heldByRoot: new Map(),
    inRoot: (root, fn) => withEditorUpdateRootScope(editor, root, fn),
    invalidationListeners: new Set(),
    nextMatchSeq: 0,
    nextReplaceToken: 0,
    nextSkipToken: 0,
    notifySnapshotIfChanged: () => {},
    pendingReplaceAfter: null,
    pendingSkipAdvance: null,
    projectedViewCache: new WeakMap(),
    projectedViewCacheCompiled: null,
    queueHeld: () => {},
    readCommittedChildren: (root) =>
      root === MAIN_ROOT_KEY ? editor.read.children() : editor.read.root(root),
    readDraftChildren: (root) =>
      withTransactionSpecDraftRead(editor, () =>
        rt.readCommittedChildren(root)
      ),
    refreshRoots: () => {},
    refreshers: new Map(),
    releaseAnchored: () => {},
    releasePendingReplaceAfter: () => {},
    releasePendingSkipAdvance: () => {},
    search: null,
    sendAllRoots: () => {},
    sendToRoot: () => {},
    snapshotListeners: new Set(),
    txDraft: null,
  };

  handleForeignChange = () => {
    const docCount = rt.search && !rt.search.failed ? rt.search.count : 0;
    const fState = rt.foreign.state();

    if (
      docCount === 0 &&
      fState.matches.length > 0 &&
      fState.activeForeignIndex === -1
    ) {
      rt.foreign.setActiveForeignIndex(0);
    } else if (
      docCount > 0 &&
      rt.currentActiveIndex === -1 &&
      fState.activeForeignIndex === -1
    ) {
      rt.activateDocumentIndex(0);
    }
    rt.currentVersion += 1;
    rt.notifySnapshotIfChanged();
  };

  const buildSnapshot = (): SearchControllerSnapshot => {
    const expectedOptions = rt.search?.options ?? DEFAULT_SEARCH_OPTIONS;
    const docCount = rt.search && !rt.search.failed ? rt.search.count : 0;
    const activeMatch = getMatchAt(rt.search, rt.currentActiveIndex);
    const foreignState = rt.foreign.state();
    const foreignCount = foreignState.matches.length;
    const activeForeignMatch =
      activeMatch === null ? foreignState.activeForeignMatch : null;
    const activeEntry: SearchActiveEntry | null = activeMatch
      ? Object.freeze({ kind: 'document' as const, match: activeMatch })
      : activeForeignMatch
        ? Object.freeze({ kind: 'foreign' as const, match: activeForeignMatch })
        : null;

    return Object.freeze({
      activeEntry,
      activeForeignMatch,
      activeIndex: rt.currentActiveIndex,
      activeMatch,
      caseSensitive: expectedOptions.caseSensitive,
      count: docCount,
      error: rt.currentError,
      foreignCount,
      query: rt.search?.query ?? '',
      regexp: expectedOptions.regexp,
      totalCount: docCount + foreignCount,
      version: rt.currentVersion,
      wholeWord: expectedOptions.wholeWord,
    });
  };

  rt.cachedSnapshot = buildSnapshot();

  const notifySnapshotIfChanged = () => {
    if (suppressNotifyDepth > 0) {
      pendingNotify = true;
      return;
    }
    const next = rt.buildSnapshot();

    if (
      rt.cachedSnapshot.activeIndex === next.activeIndex &&
      rt.cachedSnapshot.activeMatch === next.activeMatch &&
      rt.cachedSnapshot.activeForeignMatch === next.activeForeignMatch &&
      rt.cachedSnapshot.caseSensitive === next.caseSensitive &&
      rt.cachedSnapshot.count === next.count &&
      rt.cachedSnapshot.foreignCount === next.foreignCount &&
      rt.cachedSnapshot.totalCount === next.totalCount &&
      rt.cachedSnapshot.error === next.error &&
      rt.cachedSnapshot.query === next.query &&
      rt.cachedSnapshot.regexp === next.regexp &&
      rt.cachedSnapshot.version === next.version &&
      rt.cachedSnapshot.wholeWord === next.wholeWord
    ) {
      return;
    }
    rt.cachedSnapshot = next;
    for (const listener of rt.snapshotListeners) {
      listener(rt.cachedSnapshot);
    }
  };

  const allocMatchId = (key: NodeKey | null) => {
    rt.nextMatchSeq += 1;

    return `${key ?? ''}:${rt.nextMatchSeq}`;
  };

  const readCommittedChildren = (root: RootKey): readonly Descendant[] =>
    root === MAIN_ROOT_KEY
      ? rt.editor.read.children()
      : rt.editor.read.root(root);

  const readDraftChildren = (root: RootKey): readonly Descendant[] =>
    withTransactionSpecDraftRead(rt.editor, () =>
      rt.readCommittedChildren(root)
    );

  const inRoot = <T>(root: RootKey, fn: () => T): T =>
    withEditorUpdateRootScope(rt.editor, root, fn);

  const sendToRoot = (
    root: RootKey,
    nodeKeys: DecorationRefresh['nodeKeys']
  ) => {
    const set = rt.refreshers.get(root);

    if (set && set.size > 0) {
      const input = { nodeKeys };

      for (const refresher of set) refresher(input);
    }
    if (rt.invalidationListeners.size > 0) {
      const event = Object.freeze({ nodeKeys, root });

      for (const listener of rt.invalidationListeners) listener(event);
    }
  };

  const sendClearToRoot = (root: RootKey) => {
    const set = rt.refreshers.get(root);

    if (set && set.size > 0) {
      const input: DecorationRefresh = { clear: true, nodeKeys: [] };

      for (const refresher of set) refresher(input);
    }
    if (rt.invalidationListeners.size > 0) {
      const event = Object.freeze({ nodeKeys: 'all' as const, root });

      for (const listener of rt.invalidationListeners) listener(event);
    }
  };

  const sendAllRoots = () => {
    const input: DecorationRefresh = { nodeKeys: 'all' };

    for (const [root, set] of rt.refreshers) {
      for (const refresher of set) refresher(input);
      if (rt.invalidationListeners.size > 0) {
        const event = Object.freeze({ nodeKeys: 'all' as const, root });

        for (const listener of rt.invalidationListeners) listener(event);
      }
    }
    if (rt.refreshers.size === 0 && rt.invalidationListeners.size > 0) {
      const event = Object.freeze({
        nodeKeys: 'all' as const,
        root: MAIN_ROOT_KEY,
      });

      for (const listener of rt.invalidationListeners) listener(event);
    }
  };

  const queueHeld = (
    root: RootKey,
    children: readonly Descendant[],
    nodeKeys: ReadonlySet<NodeKey> | 'all'
  ) => {
    if (rt.heldAllRoots) return;
    const existing = rt.heldByRoot.get(root);

    if (
      nodeKeys === 'all' ||
      (existing && existing.children === children && existing.keys === 'all')
    ) {
      rt.heldByRoot.set(root, { children, keys: 'all' });

      return;
    }
    const target =
      existing && existing.children === children && existing.keys !== 'all'
        ? existing.keys
        : new Set<NodeKey>();

    for (const key of nodeKeys) target.add(key);
    rt.heldByRoot.set(root, { children, keys: target });
  };

  const refreshRoots = (changedByRoot: ReadonlyMap<RootKey, Set<NodeKey>>) => {
    for (const [root, keys] of changedByRoot) {
      if (keys.size === 0) continue;
      const cached = rt.search?.byRoot.get(root);

      if (cached && cached.children !== rt.readCommittedChildren(root)) {
        rt.queueHeld(root, cached.children, keys);
      } else if (
        !rt.search ||
        rt.search.failed ||
        !cached ||
        cached.matches.length === 0
      ) {
        sendClearToRoot(root);
      } else {
        rt.sendToRoot(root, [...keys]);
      }
    }
  };

  const releaseAnchored = () => {
    if (!rt.anchored) return;
    rt.anchored.anchor.release();
    for (const fallback of rt.anchored.fallbacks) fallback.release();
    rt.anchored = null;
  };

  const releasePendingReplaceAfter = () => {
    if (!rt.pendingReplaceAfter) return;
    rt.pendingReplaceAfter.anchor.release();
    rt.pendingReplaceAfter = null;
  };

  const releasePendingSkipAdvance = () => {
    if (!rt.pendingSkipAdvance) return;
    rt.pendingSkipAdvance.anchor.release();
    rt.pendingSkipAdvance = null;
  };

  rt.buildSnapshot = buildSnapshot;
  rt.notifySnapshotIfChanged = notifySnapshotIfChanged;
  rt.allocMatchId = allocMatchId;
  rt.readCommittedChildren = readCommittedChildren;
  rt.readDraftChildren = readDraftChildren;
  rt.inRoot = inRoot;
  rt.sendToRoot = sendToRoot;
  rt.sendAllRoots = sendAllRoots;
  rt.queueHeld = queueHeld;
  rt.refreshRoots = refreshRoots;
  rt.releaseAnchored = releaseAnchored;
  rt.releasePendingReplaceAfter = releasePendingReplaceAfter;
  rt.releasePendingSkipAdvance = releasePendingSkipAdvance;
  rt.cachedSnapshot = buildSnapshot();

  return rt;
};
