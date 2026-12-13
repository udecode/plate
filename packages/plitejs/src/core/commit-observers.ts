import type {
  AnyEditor as Editor,
  EditorCommit,
  EditorCommitContext,
  EditorCommitHandler,
  EditorDocumentValue,
  EditorSnapshot,
  Selection,
} from '../interfaces/editor';
import type { DocumentChange } from './change/document-change';
import { cloneValue } from './clone';
import { getEditorCommitSnapshot } from './commit';
import { getEditorLifetime } from './editor-lifetime';
import { getEditorRuntimeOwner } from './editor-runtime';
import {
  notifyObservers,
  reportEditorLifecycleError,
  runEditorObserver,
} from './lifecycle-error';
import {
  getCommitListeners,
  getFenceListeners,
  getRuntimeListeners,
} from './listener-state';
import {
  getOwnerStore,
  peekOwnerStore,
  type TransactionAfterCommitHandler,
  type TransactionDraft,
  type TransactionSnapshot,
} from './owner-store';
import { getPluginRegistry } from './plugin-registry';
import { isCoreProfilingActive, profileCoreDuration } from './profiling';
import { MAIN_ROOT_KEY } from './public-root';
import { getListenerSnapshot } from './state-snapshots';
import { withoutUpdateTagContext } from './update-context';
import {
  publishActiveCaretRoot,
  publishCaretTarget,
  selectionPositionEquals,
} from './view-state';
import { countCoreWork } from './work';

export type MaterializedAfterCommitHandler = {
  context: EditorCommitContext<Editor>;
  handler: EditorCommitHandler<Editor>;
};

export const isEditorPublishingCommit = (editor: Editor) => {
  const commits = peekOwnerStore(editor)?.commits;

  return (
    (commits?.publishingCommits ?? 0) > 0 ||
    (commits?.drainingFailedPublish ?? 0) > 0
  );
};

export const getLastStartedCommit = (editor: Editor): EditorCommit | null =>
  peekOwnerStore(getEditorRuntimeOwner(editor))?.commits
    .lastCommitListenersStarted ?? null;

export const getLastDeliveredCommitVersion = (editor: Editor) =>
  peekOwnerStore(getEditorRuntimeOwner(editor))?.commits.lastDeliveredVersion ??
  0;

export const reserveCommitObserver = (
  store: ReturnType<typeof getOwnerStore>,
  version: number
) => {
  const entry = {
    cancelled: false,
    ready: false,
    run: null as (() => void) | null,
    version,
  };
  const { observerQueue } = store.commits;
  let insertAt = observerQueue.length;

  while (insertAt > 0 && observerQueue[insertAt - 1].version > version) {
    insertAt -= 1;
  }

  observerQueue.splice(insertAt, 0, entry);

  return entry;
};

export const enqueueReadyCommitObserver = (
  store: ReturnType<typeof getOwnerStore>,
  run: () => void
) => {
  const version =
    store.commits.observerQueue.at(-1)?.version ?? store.snapshotVersion;

  store.commits.observerQueue.push({
    cancelled: false,
    ready: true,
    run,
    version,
  });
};

export const drainCommitObservers = (owner: Editor) => {
  const store = peekOwnerStore(owner);

  if (
    !store ||
    store.commits.publishingCommits > 0 ||
    store.commits.drainingObservers
  ) {
    return;
  }

  store.commits.drainingObservers = true;
  let firstError: Readonly<{ value: unknown }> | null = null;

  try {
    while (store.commits.observerQueue.length > 0) {
      if (getEditorLifetime(owner) === 'destroyed') {
        store.commits.observerQueue.length = 0;
        break;
      }

      const head = store.commits.observerQueue[0];

      if (head.cancelled) {
        store.commits.observerQueue.shift();
        continue;
      }
      if (!head.ready || !head.run) {
        break;
      }

      store.commits.observerQueue.shift();

      try {
        head.run();
      } catch (error) {
        if (!firstError) {
          firstError = { value: error };
        } else {
          reportAfterCommitError(owner, error);
        }
      }
    }
  } finally {
    store.commits.drainingObservers = false;
  }

  if (firstError) {
    throw firstError.value;
  }
};

export const runWithObserverDrainGuard = (editor: Editor, fn: () => void) => {
  const owner = getEditorRuntimeOwner(editor);
  const store = getOwnerStore(owner);

  if (store.commits.drainingObservers || store.commits.publishingCommits > 0) {
    fn();
    return;
  }

  store.commits.drainingObservers = true;
  let fnThrew = false;
  let pendingDrainError: Readonly<{ value: unknown }> | null = null;

  try {
    fn();
  } catch (error) {
    fnThrew = true;
    throw error;
  } finally {
    store.commits.drainingObservers = false;
    try {
      drainCommitObservers(owner);
    } catch (drainError) {
      if (fnThrew) {
        reportAfterCommitError(owner, drainError);
      } else {
        pendingDrainError = { value: drainError };
      }
    }
  }

  if (pendingDrainError) {
    throw pendingDrainError.value;
  }
};

/**
 * Defers commit-observer drains across a cohort of editors until `fn` finishes
 * installing every editor's commit, then drains all queued observers together.
 * Prevents any single editor's listener from observing torn multi-document state
 * or mutating/evicting a sibling editor mid-commit.
 */
export const runWithCohortObserverGuard = <T>(
  editors: readonly Editor[],
  fn: (cancelPending: () => void) => T
): T => {
  const uniqueOwners: Editor[] = [];
  const seen = new Set<Editor>();

  for (const editor of editors) {
    const owner = getEditorRuntimeOwner(editor);

    if (!seen.has(owner)) {
      seen.add(owner);
      uniqueOwners.push(owner);
    }
  }

  const entered: Editor[] = [];
  const queueStartLengths: number[] = [];

  for (const owner of uniqueOwners) {
    const store = getOwnerStore(owner);

    if (
      !store.commits.drainingObservers &&
      store.commits.publishingCommits === 0
    ) {
      store.commits.drainingObservers = true;
      entered.push(owner);
      queueStartLengths.push(store.commits.observerQueue.length);
    }
  }

  const cancelPending = () => {
    for (let i = 0; i < entered.length; i += 1) {
      const store = getOwnerStore(entered[i]);
      const startLen = queueStartLengths[i];

      for (let j = startLen; j < store.commits.observerQueue.length; j += 1) {
        store.commits.observerQueue[j].cancelled = true;
      }
    }
  };

  let fnThrew = false;
  let pendingDrainError: Readonly<{ value: unknown }> | null = null;
  let result: T;

  try {
    result = fn(cancelPending);
  } catch (error) {
    fnThrew = true;
    throw error;
  } finally {
    for (const owner of entered) {
      getOwnerStore(owner).commits.drainingObservers = false;
    }

    for (const owner of entered) {
      try {
        drainCommitObservers(owner);
      } catch (drainError) {
        if (fnThrew || pendingDrainError !== null) {
          reportAfterCommitError(owner, drainError);
        } else {
          pendingDrainError = { value: drainError };
        }
      }
    }
  }

  if (pendingDrainError) {
    throw pendingDrainError.value;
  }

  return result;
};

export const scheduleAfterCommitNotification = (
  editor: Editor,
  callback: () => void
) => {
  const store = getOwnerStore(editor);

  if (store.commits.commitNotificationDepth === 0) {
    callback();
    return;
  }

  store.commits.postCommitNotificationQueue.push(callback);
};

export const flushPostCommitNotificationQueue = (editor: Editor) => {
  const store = peekOwnerStore(editor);

  if (!store || store.commits.postCommitNotificationQueue.length === 0) return;

  const queue = store.commits.postCommitNotificationQueue;

  store.commits.postCommitNotificationQueue = [];

  let firstError: Readonly<{ value: unknown }> | null = null;

  for (const callback of queue) {
    try {
      callback();
    } catch (error) {
      if (!firstError) {
        firstError = { value: error };
      } else {
        reportAfterCommitError(editor, error);
      }
    }
  }

  if (firstError) {
    throw firstError.value;
  }
};

const EMPTY_COMMIT_ANNOTATIONS: Readonly<Record<string, unknown>> =
  Object.freeze({});

export const EMPTY_COMMIT_LIST: readonly never[] = Object.freeze([]);

export const buildCommonCommitFields = (
  editor: Editor,
  snapshot: TransactionSnapshot,
  draftContext: TransactionDraft,
  before: EditorSnapshot,
  after: EditorSnapshot,
  beforeValue: EditorDocumentValue,
  afterValue: EditorDocumentValue,
  changes: DocumentChange
) => {
  const selectionBefore: Selection = cloneValue(snapshot.selection);
  const selectionAfter: Selection = cloneValue(draftContext.caret.selection);
  const beforeIndexAt = (root: string) =>
    root === MAIN_ROOT_KEY
      ? before.index
      : Object.hasOwn(beforeValue.roots ?? {}, root)
        ? (snapshot.baseRuntimeIndexes.get(root)?.() ??
          snapshot.baseSnapshots.get(root)?.index)
        : undefined;
  const recreatedRoots =
    snapshot.deletedRoots.size > 0
      ? new Set(
          [...snapshot.deletedRoots].filter((root) =>
            Object.hasOwn(afterValue.roots ?? {}, root)
          )
        )
      : undefined;

  return {
    after,
    afterIndexAt: (root: string) =>
      Object.hasOwn(afterValue.roots ?? {}, root)
        ? (snapshot.rootIndexes.get(root) ??
          snapshot.baseRuntimeIndexes.get(root)?.())
        : undefined,
    afterValue,
    annotations:
      snapshot.annotations.size === 0
        ? EMPTY_COMMIT_ANNOTATIONS
        : Object.fromEntries(
            [...snapshot.annotations].map(([key, entry]) => [key, entry.value])
          ),
    ...(snapshot.author !== undefined ? { author: snapshot.author } : {}),
    before,
    beforeIndexAt,
    beforeValue,
    changes,
    dirtyStateKeys:
      snapshot.dirtyStateKeys.size === 0
        ? EMPTY_COMMIT_LIST
        : [...snapshot.dirtyStateKeys],
    editor,
    effects:
      snapshot.effects.length === 0 ? EMPTY_COMMIT_LIST : [...snapshot.effects],
    reboundNodeKeys:
      snapshot.reboundNodeKeys === 'all'
        ? ('all' as const)
        : snapshot.reboundNodeKeys && snapshot.reboundNodeKeys.size > 0
          ? new Set(snapshot.reboundNodeKeys)
          : undefined,
    ...(snapshot.origin !== undefined ? { origin: snapshot.origin } : {}),
    recreatedRoots:
      recreatedRoots && recreatedRoots.size > 0 ? recreatedRoots : undefined,
    replace: snapshot.reason === 'replace',
    selectionAfter,
    selectionAfterRoot: draftContext.caret.root,
    selectionBefore,
    selectionBeforeRoot: snapshot.selectionRoot,
    selectionChanged:
      !selectionPositionEquals(selectionBefore, selectionAfter) ||
      snapshot.selectionRoot !== draftContext.caret.root,
    sessionRecordsAfter: snapshot.sessionRecords,
    sessionRecordsBefore: snapshot.sessionRecordsBefore,
    tags: snapshot.tags.size === 0 ? EMPTY_COMMIT_LIST : [...snapshot.tags],
  };
};

export const notifyListeners = (
  editor: Editor,
  change: EditorCommit,
  registry = getPluginRegistry(editor)
) => {
  const store = getOwnerStore(editor);

  store.commits.commitNotificationDepth += 1;

  try {
    const runtimeListeners = getRuntimeListeners(editor);
    const fenceListeners = getFenceListeners(editor);
    const liveRegistry = getPluginRegistry(editor);
    const pluginCommitListeners = registry.commitListeners;

    let snapshot: EditorSnapshot | null = null;
    const getSnapshotForListeners = () => {
      snapshot ??= isCoreProfilingActive()
        ? profileCoreDuration('listener-snapshot', () =>
            getListenerSnapshot(editor, change)
          )
        : getListenerSnapshot(editor, change);

      return snapshot;
    };

    if ((store.lastCommit?.version ?? -1) < change.version) {
      store.lastCommit = change;
    }

    for (const listener of [...pluginCommitListeners]) {
      if (
        !pluginCommitListeners.has(listener) ||
        (registry !== liveRegistry &&
          !liveRegistry.commitListeners.has(listener))
      ) {
        continue;
      }
      countCoreWork('subscriberVisits');
      runEditorObserver(editor, 'commit-listener', () => {
        listener(change, editor);
      });
    }

    if (
      (store.commits.lastCommitListenersStarted?.version ?? 0) < change.version
    ) {
      store.commits.lastCommitListenersStarted = change;
    }

    const notifySnapshotListeners = (
      listeners: ReturnType<typeof getCommitListeners> | undefined,
      phase: 'commit-listener' | 'snapshot-listener',
      profileId: string
    ) => {
      if (
        phase === 'snapshot-listener' &&
        (!listeners || listeners.size === 0)
      ) {
        return;
      }
      const run = () => {
        notifyObservers(editor, listeners, phase, (listener) => {
          countCoreWork('subscriberVisits');
          listener(change, getSnapshotForListeners());
        });
      };

      if (isCoreProfilingActive()) {
        profileCoreDuration(profileId, run);
      } else {
        run();
      }
    };

    notifySnapshotListeners(
      getCommitListeners(editor),
      'commit-listener',
      'notify-commit-listeners'
    );
    notifySnapshotListeners(
      runtimeListeners,
      'snapshot-listener',
      'notify-runtime-listeners'
    );
    notifySnapshotListeners(
      fenceListeners,
      'snapshot-listener',
      'notify-fence-listeners'
    );

    publishCaretTarget(editor);
    publishActiveCaretRoot(editor);
    if (store.commits.lastDeliveredVersion < change.version) {
      store.commits.lastDeliveredVersion = change.version;
    }
  } finally {
    store.commits.commitNotificationDepth -= 1;
  }
};

export const materializeAfterCommitHandlers = (
  editor: Editor,
  commit: EditorCommit,
  handlers: readonly TransactionAfterCommitHandler[]
): MaterializedAfterCommitHandler[] => {
  const snapshots = new Map<string, EditorSnapshot>();

  return handlers.flatMap((registered) => {
    if (registered.kind === 'ended') return [];

    const { handler, root } = registered;
    let snapshot = snapshots.get(root);

    if (!snapshot) {
      snapshot = getEditorCommitSnapshot(commit, root, 'after');
      snapshots.set(root, snapshot);
    }

    return {
      context: {
        commit,
        editor,
        snapshot,
      },
      handler,
    };
  });
};

export const runAfterCommitHandlers = (
  handlers: readonly MaterializedAfterCommitHandler[]
) => {
  for (const { context, handler } of handlers) {
    runEditorObserver(context.editor, 'after-commit', () => {
      handler(context);
    });
  }
};

export const runEndedHandlers = (
  editor: Editor,
  handlers: readonly TransactionAfterCommitHandler[],
  order?: 'after' | 'before'
) => {
  for (const registered of handlers) {
    if (
      registered.kind === 'ended' &&
      (order === undefined ||
        registered.beforeListeners === (order === 'before'))
    ) {
      runEditorObserver(editor, 'after-commit', registered.ended);
    }
  }
};

export const drainCommitObserversSafely = (owner: Editor, editor: Editor) => {
  try {
    drainCommitObservers(owner);
  } catch (error) {
    reportAfterCommitError(editor, error);
  }
};

export const runCapturedAfterCommitStep = (
  editor: Editor,
  firstError: { current: Readonly<{ value: unknown }> | null },
  step: () => void
) => {
  try {
    withoutUpdateTagContext(editor, step);
  } catch (error) {
    if (!firstError.current) firstError.current = { value: error };
    else reportAfterCommitError(editor, error);
  }
};

export const reportAfterCommitError = (editor: Editor, cause: unknown) => {
  reportEditorLifecycleError(
    Object.freeze({
      cause,
      editor,
      phase: 'after-commit',
      pluginName: '$editor',
    })
  );
};
