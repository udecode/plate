import type {
  AnyEditor,
  EditorCommit,
  EditorCommitChangeKind,
  EditorCommitRuntimeChangeKind,
  NodeKey,
} from '../interfaces/editor';
import { hasCommitNodeKeyAny } from './commit';
import { pinIndexTarget, verifyIndexChangeToken } from './index-engine';
import {
  type EditorViewStateFacts,
  readEditorViewStateFacts,
  type SharedViewStateSubscription,
  subscribeSharedEditorViewState,
  viewStateFactsChanged,
} from './public-state';
import {
  type EditorViewStateBucket,
  type NormalizedSelectorDependencies,
  sameSelectorDependencies,
  selectorDependenciesViewSubscription,
  selectorDependenciesWantCommits,
  selectorDependenciesWantShownPreview,
} from './selector-dependencies';
import { countCoreWork } from './work';

type EqualityFn<T> = (a: T, b: T) => boolean;

type IndexToken = Readonly<{
  changedAt: number;
  errorToken: number;
  scopeKey: string;
}>;

type CommitSubscriptionEntry = {
  deps: NormalizedSelectorDependencies;
  indexPins: Array<() => void>;
  indexTokens: IndexToken[];
  notify: (commit: EditorCommit<any>) => void;
};

type KeyedBucket<K> = Map<K, Set<CommitSubscriptionEntry>>;

type EditorSelectorCommitDispatcher = {
  activeEntries: Set<CommitSubscriptionEntry>;
  allCommitEntries: Set<CommitSubscriptionEntry>;
  changeKindBuckets: KeyedBucket<EditorCommitChangeKind>;
  decorationBuckets: KeyedBucket<NodeKey>;
  dirtyIndexEntries: Set<CommitSubscriptionEntry>;
  indexEntries: Set<CommitSubscriptionEntry>;
  lastDispatchedVersion: number | undefined;
  nodeBuckets: KeyedBucket<NodeKey>;
  pathBuckets: KeyedBucket<NodeKey>;
  presenceBuckets: KeyedBucket<NodeKey>;
  recordFieldBuckets: KeyedBucket<string>;
  recordIdBuckets: KeyedBucket<string>;
  recordSetBuckets: KeyedBucket<string>;
  selectionBuckets: KeyedBucket<NodeKey>;
  stateFieldBuckets: KeyedBucket<string>;
  textBuckets: KeyedBucket<NodeKey>;
  unsubscribe: (() => void) | null;
};

type CommitSubscriptionHandle = {
  editor: AnyEditor;
  getLastDispatchedVersion: () => number | undefined;
  repinIndexes: () => void;
  unsubscribe: () => void;
  updateDeps: (nextDeps: NormalizedSelectorDependencies) => void;
};

const DISPATCHERS = new WeakMap<AnyEditor, EditorSelectorCommitDispatcher>();
const SMALL_PATH_BUCKET_THRESHOLD = 32;

const addToBucket = <K>(
  bucket: KeyedBucket<K>,
  key: K,
  entry: CommitSubscriptionEntry
) => {
  let set = bucket.get(key);

  if (!set) {
    set = new Set();
    bucket.set(key, set);
  }
  set.add(entry);
};

const removeFromBucket = <K>(
  bucket: KeyedBucket<K>,
  key: K,
  entry: CommitSubscriptionEntry
) => {
  const set = bucket.get(key);

  if (!set) return;
  set.delete(entry);
  if (set.size === 0) {
    bucket.delete(key);
  }
};

const registerCommitEntry = (
  editor: AnyEditor,
  dispatcher: EditorSelectorCommitDispatcher,
  entry: CommitSubscriptionEntry
) => {
  const { deps } = entry;

  if (!selectorDependenciesWantCommits(deps)) return;
  if (deps.allCommits) {
    dispatcher.allCommitEntries.add(entry);
    return;
  }

  if (deps.indexEntries.length > 0) {
    dispatcher.indexEntries.add(entry);
    entry.indexTokens = deps.indexEntries.map((dep) =>
      verifyIndexChangeToken(editor, dep.index, dep.key)
    );
    entry.indexPins = deps.indexEntries.map((dep) =>
      pinIndexTarget(editor, dep.index, dep.key, () => {
        dispatcher.dirtyIndexEntries.add(entry);
      })
    );
  }

  for (const kind of deps.changeKinds) {
    addToBucket(dispatcher.changeKindBuckets, kind, entry);
  }
  for (const fieldKey of deps.stateFieldKeys) {
    addToBucket(dispatcher.stateFieldBuckets, fieldKey, entry);
  }
  for (const { field, id, recordSet } of deps.recordEntries) {
    if (field !== null) {
      addToBucket(
        dispatcher.recordFieldBuckets,
        `${recordSet}\u0000${id ?? ''}\u0000${field}`,
        entry
      );
    } else if (id !== null) {
      addToBucket(dispatcher.recordIdBuckets, `${recordSet}\u0000${id}`, entry);
    } else {
      addToBucket(dispatcher.recordSetBuckets, recordSet, entry);
    }
  }
  for (const { kind, nodeKey } of deps.nodeEntries) {
    switch (kind) {
      case null: {
        addToBucket(dispatcher.nodeBuckets, nodeKey, entry);
        addToBucket(dispatcher.pathBuckets, nodeKey, entry);
        addToBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'decoration': {
        addToBucket(dispatcher.decorationBuckets, nodeKey, entry);
        break;
      }
      case 'node': {
        addToBucket(dispatcher.nodeBuckets, nodeKey, entry);
        break;
      }
      case 'path': {
        addToBucket(dispatcher.pathBuckets, nodeKey, entry);
        break;
      }
      case 'presence': {
        addToBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'selection': {
        addToBucket(dispatcher.selectionBuckets, nodeKey, entry);
        break;
      }
      case 'text': {
        addToBucket(dispatcher.textBuckets, nodeKey, entry);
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

  if (entry.indexPins.length > 0) {
    for (const unpin of entry.indexPins) unpin();
    entry.indexPins = [];
    entry.indexTokens = [];
    dispatcher.indexEntries.delete(entry);
    dispatcher.dirtyIndexEntries.delete(entry);
  }

  if (!selectorDependenciesWantCommits(deps)) return;
  if (deps.allCommits) {
    dispatcher.allCommitEntries.delete(entry);
    return;
  }

  for (const kind of deps.changeKinds) {
    removeFromBucket(dispatcher.changeKindBuckets, kind, entry);
  }
  for (const fieldKey of deps.stateFieldKeys) {
    removeFromBucket(dispatcher.stateFieldBuckets, fieldKey, entry);
  }
  for (const { field, id, recordSet } of deps.recordEntries) {
    if (field !== null) {
      removeFromBucket(
        dispatcher.recordFieldBuckets,
        `${recordSet}\u0000${id ?? ''}\u0000${field}`,
        entry
      );
    } else if (id !== null) {
      removeFromBucket(
        dispatcher.recordIdBuckets,
        `${recordSet}\u0000${id}`,
        entry
      );
    } else {
      removeFromBucket(dispatcher.recordSetBuckets, recordSet, entry);
    }
  }
  for (const { kind, nodeKey } of deps.nodeEntries) {
    switch (kind) {
      case null: {
        removeFromBucket(dispatcher.nodeBuckets, nodeKey, entry);
        removeFromBucket(dispatcher.pathBuckets, nodeKey, entry);
        removeFromBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'decoration': {
        removeFromBucket(dispatcher.decorationBuckets, nodeKey, entry);
        break;
      }
      case 'node': {
        removeFromBucket(dispatcher.nodeBuckets, nodeKey, entry);
        break;
      }
      case 'path': {
        removeFromBucket(dispatcher.pathBuckets, nodeKey, entry);
        break;
      }
      case 'presence': {
        removeFromBucket(dispatcher.presenceBuckets, nodeKey, entry);
        break;
      }
      case 'selection': {
        removeFromBucket(dispatcher.selectionBuckets, nodeKey, entry);
        break;
      }
      case 'text': {
        removeFromBucket(dispatcher.textBuckets, nodeKey, entry);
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
    allCommitEntries: new Set(),
    changeKindBuckets: new Map(),
    decorationBuckets: new Map(),
    dirtyIndexEntries: new Set(),
    indexEntries: new Set(),
    lastDispatchedVersion: editor.read.lastCommit()?.version,
    nodeBuckets: new Map(),
    pathBuckets: new Map(),
    presenceBuckets: new Map(),
    recordFieldBuckets: new Map(),
    recordIdBuckets: new Map(),
    recordSetBuckets: new Map(),
    selectionBuckets: new Map(),
    stateFieldBuckets: new Map(),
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
      countCoreWork('subscriberVisits');
      entry.notify(commit);
    };
    const fireSet = (set: Set<CommitSubscriptionEntry>) => {
      for (const entry of [...set]) {
        if (!set.has(entry)) continue;
        fire(entry);
      }
    };

    if (created.allCommitEntries.size > 0) {
      fireSet(created.allCommitEntries);
    }

    if (created.dirtyIndexEntries.size > 0) {
      const pending = [...created.dirtyIndexEntries];

      created.dirtyIndexEntries.clear();
      for (const entry of pending) {
        if (!created.indexEntries.has(entry)) continue;
        let indexChanged = false;
        const { indexEntries } = entry.deps;

        for (let i = 0; i < indexEntries.length; i += 1) {
          const dep = indexEntries[i];
          const prev = entry.indexTokens[i];

          try {
            const next = verifyIndexChangeToken(editor, dep.index, dep.key);

            entry.indexTokens[i] = next;
            if (
              !prev ||
              prev.changedAt !== next.changedAt ||
              prev.errorToken !== next.errorToken ||
              prev.scopeKey !== next.scopeKey
            ) {
              indexChanged = true;
            }
          } catch {
            // Isolate verification errors per entry so one failing index/bucket
            // never drops notifications for unrelated subscribers.
            entry.indexTokens[i] = {
              changedAt: -1,
              errorToken: -1,
              scopeKey: '',
            };
            indexChanged = true;
          }
        }
        if (indexChanged) {
          fire(entry);
        }
      }
    }

    let hasConfigDirty: boolean | undefined;
    const isConfigDirty = () =>
      (hasConfigDirty ??= commit.changed.hasAny('configuration'));

    if (created.changeKindBuckets.size > 0) {
      for (const [kind, set] of [...created.changeKindBuckets.entries()]) {
        const matched =
          kind === 'selection'
            ? commit.selectionChanged || commit.changed.hasAny('selection')
            : kind === 'document'
              ? isConfigDirty() || commit.changed.hasAny('document')
              : commit.changed.hasAny(kind);

        if (!matched) continue;
        fireSet(set);
      }
    }

    if (
      created.stateFieldBuckets.size > 0 &&
      (commit.dirtyStateKeys.length > 0 || isConfigDirty())
    ) {
      if (isConfigDirty()) {
        for (const set of [...created.stateFieldBuckets.values()]) {
          fireSet(set);
        }
      } else {
        for (const fieldKey of commit.dirtyStateKeys) {
          const set = created.stateFieldBuckets.get(fieldKey);

          if (!set) continue;
          fireSet(set);
        }
      }
    }

    if (
      created.recordSetBuckets.size > 0 ||
      created.recordIdBuckets.size > 0 ||
      created.recordFieldBuckets.size > 0
    ) {
      if (isConfigDirty() || commit.changed.hasAny('replace')) {
        for (const set of [...created.recordSetBuckets.values()]) fireSet(set);
        for (const set of [...created.recordIdBuckets.values()]) fireSet(set);
        for (const set of [...created.recordFieldBuckets.values()]) {
          fireSet(set);
        }
      } else if (commit.changed.hasAny('records')) {
        for (const delta of commit.changed.records()) {
          const setEntries = created.recordSetBuckets.get(delta.recordSet);

          if (setEntries) fireSet(setEntries);
          const idEntries = created.recordIdBuckets.get(
            `${delta.recordSet}\u0000${delta.id}`
          );

          if (idEntries) fireSet(idEntries);
          if (created.recordFieldBuckets.size > 0) {
            for (const field of delta.changedFields) {
              const setFieldEntries = created.recordFieldBuckets.get(
                `${delta.recordSet}\u0000\u0000${field}`
              );

              if (setFieldEntries) fireSet(setFieldEntries);
              const idFieldEntries = created.recordFieldBuckets.get(
                `${delta.recordSet}\u0000${delta.id}\u0000${field}`
              );

              if (idFieldEntries) fireSet(idFieldEntries);
            }
          }
        }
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
      bucket: KeyedBucket<NodeKey>,
      keys: readonly NodeKey[]
    ) => {
      for (const key of keys) {
        const set = bucket.get(key);

        if (!set) continue;
        fireSet(set);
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
            fireSet(set);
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
          fireSet(set);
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
  const entry: CommitSubscriptionEntry = {
    deps: initialDeps,
    indexPins: [],
    indexTokens: [],
    notify,
  };
  let active = true;

  dispatcher.activeEntries.add(entry);
  registerCommitEntry(editor, dispatcher, entry);

  return {
    editor,
    getLastDispatchedVersion: () => dispatcher.lastDispatchedVersion,
    repinIndexes: () => {
      if (!active || entry.deps.indexEntries.length === 0) return;
      for (const unpin of entry.indexPins) unpin();
      dispatcher.dirtyIndexEntries.delete(entry);
      entry.indexTokens = entry.deps.indexEntries.map((dep) =>
        verifyIndexChangeToken(editor, dep.index, dep.key)
      );
      entry.indexPins = entry.deps.indexEntries.map((dep) =>
        pinIndexTarget(editor, dep.index, dep.key, () => {
          dispatcher.dirtyIndexEntries.add(entry);
        })
      );
    },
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
      registerCommitEntry(editor, dispatcher, entry);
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
    indexEntries: [],
    nodeEntries: [],
    recordEntries: [],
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
              activeCommitSub?.repinIndexes();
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
