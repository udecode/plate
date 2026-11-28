import type {
  AnyEditor,
  EditorCommit,
  EditorCommitChangeKind,
  EditorCommitRuntimeChangeKind,
  NodeKey,
} from '../interfaces/editor';
import { hasCommitNodeKeyAny } from './commit';
import {
  type EditorViewStateFacts,
  readEditorViewStateFacts,
  type SharedViewStateSubscription,
  subscribeSharedEditorViewState,
  viewStateFactsChanged,
} from './public-state';
import {
  commitMatchesSelectorDependencies,
  type EditorViewStateBucket,
  type NormalizedSelectorDependencies,
  sameSelectorDependencies,
  selectorDependenciesViewSubscription,
  selectorDependenciesWantCommits,
  selectorDependenciesWantShownPreview,
} from './selector-dependencies';
import { countCoreWork } from './work';

type EqualityFn<T> = (a: T, b: T) => boolean;

type CommitSubscriptionEntry = {
  deps: NormalizedSelectorDependencies;
  notify: (commit: EditorCommit<any>) => void;
};

type NodeKeyBucket = Map<NodeKey, Set<CommitSubscriptionEntry>>;

type EditorSelectorCommitDispatcher = {
  activeEntries: Set<CommitSubscriptionEntry>;
  decorationBuckets: NodeKeyBucket;
  globalEntries: Set<CommitSubscriptionEntry>;
  lastDispatchedVersion: number | undefined;
  nodeBuckets: NodeKeyBucket;
  pathBuckets: NodeKeyBucket;
  presenceBuckets: NodeKeyBucket;
  selectionBuckets: NodeKeyBucket;
  textBuckets: NodeKeyBucket;
  unsubscribe: (() => void) | null;
};

type CommitSubscriptionHandle = {
  editor: AnyEditor;
  getLastDispatchedVersion: () => number | undefined;
  unsubscribe: () => void;
  updateDeps: (nextDeps: NormalizedSelectorDependencies) => void;
};

const DISPATCHERS = new WeakMap<AnyEditor, EditorSelectorCommitDispatcher>();
const SMALL_PATH_BUCKET_THRESHOLD = 32;

const isPureNodeKeyDeps = (deps: NormalizedSelectorDependencies): boolean =>
  !deps.allCommits &&
  deps.changeKinds.length === 0 &&
  deps.stateFieldKeys.length === 0 &&
  deps.nodeEntries.length > 0;

const addToNodeBucket = (
  bucket: NodeKeyBucket,
  nodeKey: NodeKey,
  entry: CommitSubscriptionEntry
) => {
  let set = bucket.get(nodeKey);

  if (!set) {
    set = new Set();
    bucket.set(nodeKey, set);
  }
  set.add(entry);
};

const removeFromNodeBucket = (
  bucket: NodeKeyBucket,
  nodeKey: NodeKey,
  entry: CommitSubscriptionEntry
) => {
  const set = bucket.get(nodeKey);

  if (!set) return;
  set.delete(entry);
  if (set.size === 0) {
    bucket.delete(nodeKey);
  }
};

const registerCommitEntry = (
  dispatcher: EditorSelectorCommitDispatcher,
  entry: CommitSubscriptionEntry
) => {
  const { deps } = entry;

  if (!selectorDependenciesWantCommits(deps)) return;
  if (!isPureNodeKeyDeps(deps)) {
    dispatcher.globalEntries.add(entry);
    return;
  }

  for (const { kind, nodeKey } of deps.nodeEntries) {
    switch (kind) {
      case null: {
        addToNodeBucket(dispatcher.nodeBuckets, nodeKey, entry);
        addToNodeBucket(dispatcher.pathBuckets, nodeKey, entry);
        addToNodeBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'decoration': {
        addToNodeBucket(dispatcher.decorationBuckets, nodeKey, entry);
        break;
      }
      case 'node': {
        addToNodeBucket(dispatcher.nodeBuckets, nodeKey, entry);
        break;
      }
      case 'path': {
        addToNodeBucket(dispatcher.pathBuckets, nodeKey, entry);
        break;
      }
      case 'presence': {
        addToNodeBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'selection': {
        addToNodeBucket(dispatcher.selectionBuckets, nodeKey, entry);
        break;
      }
      case 'text': {
        addToNodeBucket(dispatcher.textBuckets, nodeKey, entry);
        break;
      }
    }
  }
};

const unregisterCommitEntry = (
  dispatcher: EditorSelectorCommitDispatcher,
  entry: CommitSubscriptionEntry
) => {
  const { deps } = entry;

  if (!selectorDependenciesWantCommits(deps)) return;
  if (!isPureNodeKeyDeps(deps)) {
    dispatcher.globalEntries.delete(entry);
    return;
  }

  for (const { kind, nodeKey } of deps.nodeEntries) {
    switch (kind) {
      case null: {
        removeFromNodeBucket(dispatcher.nodeBuckets, nodeKey, entry);
        removeFromNodeBucket(dispatcher.pathBuckets, nodeKey, entry);
        removeFromNodeBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'decoration': {
        removeFromNodeBucket(dispatcher.decorationBuckets, nodeKey, entry);
        break;
      }
      case 'node': {
        removeFromNodeBucket(dispatcher.nodeBuckets, nodeKey, entry);
        break;
      }
      case 'path': {
        removeFromNodeBucket(dispatcher.pathBuckets, nodeKey, entry);
        break;
      }
      case 'presence': {
        removeFromNodeBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'selection': {
        removeFromNodeBucket(dispatcher.selectionBuckets, nodeKey, entry);
        break;
      }
      case 'text': {
        removeFromNodeBucket(dispatcher.textBuckets, nodeKey, entry);
        break;
      }
    }
  }
};

const getOrCreateDispatcher = (
  editor: AnyEditor
): EditorSelectorCommitDispatcher => {
  const dispatcher = DISPATCHERS.get(editor);

  if (dispatcher) return dispatcher;

  const created: EditorSelectorCommitDispatcher = {
    activeEntries: new Set(),
    decorationBuckets: new Map(),
    globalEntries: new Set(),
    lastDispatchedVersion: editor.read.lastCommit()?.version,
    nodeBuckets: new Map(),
    pathBuckets: new Map(),
    presenceBuckets: new Map(),
    selectionBuckets: new Map(),
    textBuckets: new Map(),
    unsubscribe: null,
  };

  const dispatch = (commit: EditorCommit<any>) => {
    if (
      created.lastDispatchedVersion === undefined ||
      commit.version > created.lastDispatchedVersion
    ) {
      created.lastDispatchedVersion = commit.version;
    }

    const notified = new Set<CommitSubscriptionEntry>();
    const fire = (entry: CommitSubscriptionEntry) => {
      if (notified.has(entry) || !created.activeEntries.has(entry)) return;
      notified.add(entry);
      entry.notify(commit);
    };

    for (const entry of [...created.globalEntries]) {
      if (
        created.activeEntries.has(entry) &&
        commitMatchesSelectorDependencies(editor, commit, entry.deps)
      ) {
        fire(entry);
      }
    }

    if (
      created.nodeBuckets.size === 0 &&
      created.pathBuckets.size === 0 &&
      created.presenceBuckets.size === 0 &&
      created.textBuckets.size === 0 &&
      created.selectionBuckets.size === 0 &&
      created.decorationBuckets.size === 0
    ) {
      return;
    }

    const root = editor.read.view.root();
    const has = (kind: EditorCommitChangeKind) =>
      root !== undefined
        ? commit.changed.has(kind, root)
        : commit.changed.hasAny(kind);
    const keysFor = (kind: EditorCommitRuntimeChangeKind) =>
      root !== undefined
        ? commit.changed.nodeKeys(kind, root)
        : commit.changed.nodeKeysAll(kind);
    const hasKey = (key: NodeKey, kind: EditorCommitRuntimeChangeKind) =>
      root !== undefined
        ? commit.changed.hasNodeKey(key, kind, root)
        : hasCommitNodeKeyAny(commit, key, kind);
    const fireBucketKeys = (
      bucket: NodeKeyBucket,
      keys: readonly NodeKey[]
    ) => {
      for (const key of keys) {
        const set = bucket.get(key);

        if (!set) continue;
        for (const entry of [...set]) {
          fire(entry);
        }
      }
    };

    if (created.nodeBuckets.size > 0 && has('document')) {
      fireBucketKeys(created.nodeBuckets, keysFor('node'));
    }
    if (created.presenceBuckets.size > 0 && has('structure')) {
      fireBucketKeys(created.presenceBuckets, keysFor('presence'));
    }
    if (created.textBuckets.size > 0 && has('text')) {
      fireBucketKeys(created.textBuckets, keysFor('text'));
    }
    if (created.selectionBuckets.size > 0) {
      if (commit.selectionChanged) {
        fireBucketKeys(created.selectionBuckets, keysFor('selection'));
      } else if (commit.changed.hasAny('structure')) {
        for (const key of keysFor('selection')) {
          const set = created.selectionBuckets.get(key);

          if (!set) continue;
          if (hasKey(key, 'path') || hasKey(key, 'presence')) {
            for (const entry of [...set]) {
              fire(entry);
            }
          }
        }
      }
    }
    if (
      created.decorationBuckets.size > 0 &&
      (has('document') || commit.selectionChanged || has('selection'))
    ) {
      fireBucketKeys(created.decorationBuckets, keysFor('decoration'));
    }
    if (created.pathBuckets.size > 0 && has('structure')) {
      if (created.pathBuckets.size <= SMALL_PATH_BUCKET_THRESHOLD) {
        for (const [key, set] of [...created.pathBuckets.entries()]) {
          if (!hasKey(key, 'path')) continue;
          for (const entry of [...set]) {
            fire(entry);
          }
        }
      } else {
        fireBucketKeys(created.pathBuckets, keysFor('path'));
      }
    }
  };

  created.unsubscribe = editor.subscribeCommit(dispatch);
  DISPATCHERS.set(editor, created);

  return created;
};

const subscribeEditorSelectorCommit = (
  editor: AnyEditor,
  initialDeps: NormalizedSelectorDependencies,
  notify: (commit: EditorCommit<any>) => void
): CommitSubscriptionHandle => {
  const dispatcher = getOrCreateDispatcher(editor);
  const entry: CommitSubscriptionEntry = { deps: initialDeps, notify };
  let active = true;

  dispatcher.activeEntries.add(entry);
  registerCommitEntry(dispatcher, entry);

  return {
    editor,
    getLastDispatchedVersion: () => dispatcher.lastDispatchedVersion,
    unsubscribe: () => {
      if (!active) return;
      active = false;
      dispatcher.activeEntries.delete(entry);
      unregisterCommitEntry(dispatcher, entry);
      if (dispatcher.activeEntries.size === 0) {
        dispatcher.unsubscribe?.();
        dispatcher.unsubscribe = null;
        if (DISPATCHERS.get(editor) === dispatcher) {
          DISPATCHERS.delete(editor);
        }
      }
    },
    updateDeps: (nextDeps) => {
      if (!active || sameSelectorDependencies(entry.deps, nextDeps)) return;
      unregisterCommitEntry(dispatcher, entry);
      entry.deps = nextDeps;
      registerCommitEntry(dispatcher, entry);
    },
  };
};

type Selected<T> = {
  deps: NormalizedSelectorDependencies;
  editor: AnyEditor;
  equalityFn: EqualityFn<T>;
  facts: EditorViewStateFacts;
  revision: number;
  selector: (editor: AnyEditor) => T;
  value: T;
  version: number | undefined;
};

const matchesSelected = <T>(
  entry: Selected<T>,
  editor: AnyEditor,
  selector: (editor: AnyEditor) => T,
  equalityFn: EqualityFn<T>,
  facts: EditorViewStateFacts,
  revision: number
): boolean =>
  entry.editor === editor &&
  entry.selector === selector &&
  entry.equalityFn === equalityFn &&
  entry.revision === revision &&
  !viewStateFactsChanged(entry.facts, facts, entry.deps);

const buildSyncDeps = (
  deps: NormalizedSelectorDependencies
): NormalizedSelectorDependencies => {
  const wantsCommits = selectorDependenciesWantCommits(deps);
  const wantsShownPreview = selectorDependenciesWantShownPreview(deps);
  const { allViewKinds, viewKinds } = deps;
  const activeViewKinds: EditorViewStateBucket[] = [];

  if (!allViewKinds) {
    if (viewKinds.includes('authored')) activeViewKinds.push('authored');
    if (viewKinds.includes('composing')) activeViewKinds.push('composing');
    if (viewKinds.includes('focused')) activeViewKinds.push('focused');
    if (viewKinds.includes('readOnly')) activeViewKinds.push('readOnly');
  }

  return {
    all: wantsShownPreview && allViewKinds,
    allCommits: wantsShownPreview,
    allViewKinds,
    changeKinds: wantsCommits && !wantsShownPreview ? ['state'] : [],
    nodeEntries: [],
    stateFieldKeys: [],
    viewKinds: activeViewKinds,
  };
};

export type EditorSelectorSubscribeOptions = {
  hasExplicitEditor: boolean;
  resolve: () => AnyEditor | undefined;
  subscribeTarget?: (onTargetChange: () => void) => () => void;
};

export type EditorSelectorStore<T> = {
  commit: (
    editor: AnyEditor | undefined,
    selector: (editor: AnyEditor) => T,
    equalityFn: EqualityFn<T>,
    value: T,
    renderedRevision: number,
    nextDeps: NormalizedSelectorDependencies
  ) => void;
  getRevision: () => number;
  read: (
    editor: AnyEditor | undefined,
    selector: (editor: AnyEditor) => T,
    equalityFn: EqualityFn<T>,
    activeDeps: NormalizedSelectorDependencies,
    missingEditorMessage: string
  ) => T;
  subscribe: (
    listener: () => void,
    deps: NormalizedSelectorDependencies,
    options: EditorSelectorSubscribeOptions
  ) => () => void;
};

export const createEditorSelectorStore = <T>(
  initialDeps: NormalizedSelectorDependencies
): EditorSelectorStore<T> => {
  let committed: Selected<T> | undefined;
  let tentative: Selected<T> | undefined;
  let committedDeps = initialDeps;
  let revision = 0;
  let seenDeps = initialDeps;
  let seenEditor: AnyEditor | undefined;
  let seenFacts: EditorViewStateFacts | undefined;
  let seenVersion: number | undefined;
  let notify: (() => void) | undefined;
  let activeCommitSub: CommitSubscriptionHandle | undefined;
  let inSubscriptionCheck = false;
  let subscriptionError: Error | undefined;

  const notifyListener = (listener: (() => void) | undefined) => {
    if (!listener) return;
    inSubscriptionCheck = true;
    try {
      listener();
    } finally {
      inSubscriptionCheck = false;
    }
  };

  const versionCoveredByDispatcher = (
    editor: AnyEditor,
    version: number | undefined
  ) =>
    activeCommitSub?.editor === editor &&
    activeCommitSub.getLastDispatchedVersion() === version;

  const syncEditorVersion = (
    editor: AnyEditor | undefined,
    activeDeps: NormalizedSelectorDependencies
  ) => {
    const version = editor?.read.lastCommit()?.version;
    const facts = editor
      ? readEditorViewStateFacts(editor, activeDeps)
      : undefined;
    const wantsCommits = selectorDependenciesWantCommits(activeDeps);
    const commitMissed =
      wantsCommits &&
      version !== seenVersion &&
      (!editor || !versionCoveredByDispatcher(editor, version));

    if (
      editor !== seenEditor ||
      commitMissed ||
      (facts &&
        (!seenFacts || viewStateFactsChanged(seenFacts, facts, activeDeps)))
    ) {
      seenEditor = editor;
      seenFacts = facts;
      seenVersion = version;
      revision += 1;
      return true;
    }
    if (editor && version !== seenVersion) {
      seenVersion = version;
    }
    return false;
  };

  const factsChanged = (editor: AnyEditor) => {
    const nextFacts = readEditorViewStateFacts(editor, committedDeps);

    if (
      seenEditor === editor &&
      sameSelectorDependencies(seenDeps, committedDeps) &&
      seenFacts &&
      !viewStateFactsChanged(seenFacts, nextFacts, committedDeps)
    ) {
      return false;
    }
    seenDeps = committedDeps;
    seenEditor = editor;
    seenFacts = nextFacts;
    return true;
  };

  return {
    commit: (
      editor,
      selector,
      equalityFn,
      value,
      renderedRevision,
      nextDeps
    ) => {
      const depsChanged = !sameSelectorDependencies(committedDeps, nextDeps);

      if (depsChanged) {
        committedDeps = nextDeps;
        activeCommitSub?.updateDeps(committedDeps);
      }

      let changed = false;

      if (editor) {
        const facts = readEditorViewStateFacts(editor, committedDeps);
        const version = editor.read.lastCommit()?.version;
        const fromTentative =
          tentative &&
          tentative.revision === renderedRevision &&
          tentative.selector === selector &&
          tentative.equalityFn === equalityFn &&
          sameSelectorDependencies(tentative.deps, committedDeps)
            ? tentative
            : null;
        tentative = undefined;
        const rendered =
          fromTentative ??
          (committed &&
          committed.revision === renderedRevision &&
          committed.selector === selector &&
          committed.equalityFn === equalityFn &&
          sameSelectorDependencies(committed.deps, committedDeps)
            ? committed
            : null);

        committed = {
          deps: committedDeps,
          editor: rendered ? rendered.editor : editor,
          equalityFn,
          facts: rendered ? rendered.facts : facts,
          revision: renderedRevision,
          selector,
          value,
          version: rendered ? rendered.version : version,
        };

        if (renderedRevision === revision) {
          if (fromTentative) {
            seenDeps = fromTentative.deps;
            seenEditor = fromTentative.editor;
            seenFacts = fromTentative.facts;
            seenVersion = fromTentative.version;
          }
          const wantsCommits = selectorDependenciesWantCommits(committedDeps);
          const commitMissed =
            wantsCommits &&
            version !== seenVersion &&
            (depsChanged || !versionCoveredByDispatcher(editor, version));

          if (
            editor !== seenEditor ||
            !sameSelectorDependencies(seenDeps, committedDeps) ||
            commitMissed ||
            !seenFacts ||
            viewStateFactsChanged(seenFacts, facts, committedDeps)
          ) {
            seenDeps = committedDeps;
            seenEditor = editor;
            seenFacts = facts;
            seenVersion = version;
            changed = true;
          } else if (version !== seenVersion) {
            seenVersion = version;
          }
        }
      }

      if (changed) {
        revision += 1;
        notifyListener(notify);
      }
    },
    getRevision: () => revision,
    read: (editor, selector, equalityFn, activeDeps, missingEditorMessage) => {
      if (!editor) {
        throw new Error(missingEditorMessage);
      }

      const version = editor.read.lastCommit()?.version;
      const readDeps = committed ? committed.deps : activeDeps;
      const facts = readEditorViewStateFacts(editor, readDeps);

      if (seenEditor === undefined) {
        seenDeps = activeDeps;
        seenEditor = editor;
        seenFacts = facts;
        seenVersion = version;
      }
      if (
        committed &&
        !subscriptionError &&
        matchesSelected(
          committed,
          editor,
          selector,
          equalityFn,
          facts,
          revision
        )
      ) {
        if (sameSelectorDependencies(committed.deps, activeDeps)) {
          return committed.value;
        }
        const wantsNewCommits = selectorDependenciesWantCommits(activeDeps);
        const versionMoved = wantsNewCommits && version !== committed.version;
        const activeFacts = readEditorViewStateFacts(editor, activeDeps);

        if (
          !versionMoved &&
          !viewStateFactsChanged(committed.facts, activeFacts, activeDeps)
        ) {
          return committed.value;
        }
      }
      if (
        tentative &&
        !subscriptionError &&
        tentative.version === version &&
        sameSelectorDependencies(tentative.deps, activeDeps) &&
        matchesSelected(
          tentative,
          editor,
          selector,
          equalityFn,
          readEditorViewStateFacts(editor, tentative.deps),
          revision
        )
      ) {
        return tentative.value;
      }
      if (committed) {
        countCoreWork('selectorVisits');
      }

      let raw: T;
      try {
        raw = editor.read(() => selector(editor));
      } catch (error) {
        if (inSubscriptionCheck) {
          subscriptionError =
            error instanceof Error ? error : new Error(String(error));
        } else if (
          subscriptionError &&
          error instanceof Error &&
          !error.message.includes(
            'The error may be correlated with this previous error:'
          )
        ) {
          error.message += `\nThe error may be correlated with this previous error:\n${subscriptionError.stack}\n\n`;
        }
        throw error;
      }

      subscriptionError = undefined;
      const value =
        committed && equalityFn(committed.value, raw) ? committed.value : raw;
      const tentativeFacts =
        readDeps === activeDeps
          ? facts
          : readEditorViewStateFacts(editor, activeDeps);

      tentative = {
        deps: activeDeps,
        editor,
        equalityFn,
        facts: tentativeFacts,
        revision,
        selector,
        value,
        version,
      };

      return value;
    },
    subscribe: (listener, deps, options) => {
      notify = listener;

      const wantsCommits = selectorDependenciesWantCommits(deps);
      const syncDeps = buildSyncDeps(deps);
      const activeViewSub: SharedViewStateSubscription | null =
        selectorDependenciesViewSubscription(syncDeps);
      let editor: AnyEditor | undefined;
      let stopView: (() => void) | undefined;

      const follow = () => {
        const next = options.resolve();
        const changed = syncEditorVersion(next, syncDeps);

        if (next === editor) return changed;

        activeCommitSub?.unsubscribe();
        stopView?.();
        activeCommitSub = undefined;
        stopView = undefined;
        editor = next;

        if (!next) return true;

        if (wantsCommits) {
          activeCommitSub = subscribeEditorSelectorCommit(
            next,
            committedDeps,
            (change) => {
              if (!options.hasExplicitEditor && options.resolve() !== next) {
                if (follow()) notifyListener(listener);
                return;
              }
              seenVersion = change.version;
              revision += 1;
              notifyListener(listener);
            }
          );
        }
        if (activeViewSub !== null) {
          stopView = subscribeSharedEditorViewState(next, activeViewSub, () => {
            if (!options.hasExplicitEditor && options.resolve() !== next) {
              if (follow()) notifyListener(listener);
              return;
            }
            if (factsChanged(next)) {
              revision += 1;
              notifyListener(listener);
            }
          });
        }

        return true;
      };

      follow();

      const stopTarget = options.hasExplicitEditor
        ? undefined
        : options.subscribeTarget?.(() => {
            if (follow()) notifyListener(listener);
          });

      return () => {
        notify = undefined;
        stopTarget?.();
        activeCommitSub?.unsubscribe();
        activeCommitSub = undefined;
        stopView?.();
      };
    },
  };
};
