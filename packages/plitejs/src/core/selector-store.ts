import type { AnyEditor } from '../interfaces/editor';
import { getEditorRuntimeOwner, hasEditorRuntime } from './editor-runtime';
import { isEditorLensView } from './lens-host';
import {
  type EditorViewStateFacts,
  getLastCommit,
  readEditorViewStateFacts,
  type SharedViewStateSubscription,
  subscribeSharedEditorViewState,
  viewStateFactsChanged,
} from './public-state';
import {
  type CommitSubscriptionHandle,
  subscribeEditorSelectorCommit,
} from './selector-commit-dispatcher';
import {
  type EditorViewStateBucket,
  type NormalizedSelectorDependencies,
  sameSelectorDependencies,
  selectorDependenciesViewSubscription,
  selectorDependenciesWantCommits,
  selectorDependenciesWantShownPreview,
} from './selector-dependencies';
import { countCoreWork } from './work';

const readEditorCommitVersion = (
  editor: AnyEditor | undefined
): number | undefined => {
  if (!editor) return undefined;
  if (hasEditorRuntime(editor) && !isEditorLensView(editor)) {
    return getLastCommit(getEditorRuntimeOwner(editor))?.version;
  }

  return editor.read.lastCommit()?.version;
};

type EqualityFn<T> = (a: T, b: T) => boolean;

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

type EditorSelectorSubscribeOptions = {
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
    const version = readEditorCommitVersion(editor);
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
        const version = readEditorCommitVersion(editor);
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

      const version = readEditorCommitVersion(editor);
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
