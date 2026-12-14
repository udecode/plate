import type {
  AnyEditor,
  EditorCommit,
  EditorSnapshot,
  Value,
} from '../interfaces/editor';
import { getEditorKernel } from '../kernel/editor-kernel';
import { getEditorCommitSnapshot } from './commit';
import {
  getLastStartedCommit,
  runWithObserverDrainGuard,
} from './commit-observers';
import { hydrateCoreCapabilitiesOntoEditor } from './create-core-editor';
import { getEditorRuntimeOwner } from './editor-runtime';
import { runEditorObserver } from './lifecycle-error';

export type PublishedCommitListener<V extends Value = Value> = (
  commit: EditorCommit<V>,
  snapshot: EditorSnapshot<V>
) => void;

export type SubscribePublishedCommitsOptions = {
  catchUpFromVersion?: number;
};

type PublishedCommitRegistration = {
  listener: PublishedCommitListener;
};

type PublishedCommitBus = {
  lastCommit: EditorCommit | null;
  lastVersion: number;
  listeners: Set<PublishedCommitRegistration>;
  unsubscribe: (() => void) | null;
};

const PUBLISHED_COMMIT_BUSES = new WeakMap<object, PublishedCommitBus>();

/**
 * Subscribe to commits published by an editor's owning runtime through one
 * shared bus per runtime owner, with optional monotonic mount catch-up.
 *
 * @internal
 */
export const subscribePublishedCommits = <V extends Value = Value>(
  editor: AnyEditor<V>,
  listener: PublishedCommitListener<V>,
  options: SubscribePublishedCommitsOptions = {}
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);
  const kernel = getEditorKernel(owner);

  if (kernel && !kernel.coreHydrated) {
    hydrateCoreCapabilitiesOntoEditor(owner, kernel);
  }
  let bus = PUBLISHED_COMMIT_BUSES.get(owner);

  if (!bus) {
    const started = getLastStartedCommit(owner);

    bus = {
      lastCommit: started,
      lastVersion: started?.version ?? 0,
      listeners: new Set(),
      unsubscribe: null,
    };
    PUBLISHED_COMMIT_BUSES.set(owner, bus);
  }

  const registration: PublishedCommitRegistration = {
    listener: listener as PublishedCommitListener,
  };
  const wasEmpty = bus.listeners.size === 0;
  const activeBus = bus;

  const notifyAll = (
    nextCommit: EditorCommit,
    nextSnapshot: EditorSnapshot
  ) => {
    for (const current of [...activeBus.listeners]) {
      if (!activeBus.listeners.has(current)) continue;
      runEditorObserver(
        owner,
        'commit-listener',
        () => {
          current.listener(nextCommit, nextSnapshot);
        },
        'EditorRuntime'
      );
    }
  };

  activeBus.listeners.add(registration);

  if (wasEmpty) {
    const started = getLastStartedCommit(owner);

    activeBus.lastCommit = started;
    activeBus.lastVersion = started?.version ?? 0;

    activeBus.unsubscribe = owner.subscribeCommit((commit, snapshot) => {
      if (commit.version <= activeBus.lastVersion) return;
      activeBus.lastVersion = commit.version;
      activeBus.lastCommit = commit;
      notifyAll(commit, snapshot);
    });
  }

  if (options.catchUpFromVersion !== undefined) {
    const catchUpCommit = activeBus.lastCommit;

    if (
      catchUpCommit &&
      catchUpCommit.version > options.catchUpFromVersion &&
      activeBus.listeners.has(registration)
    ) {
      const catchUpSnapshot = getEditorCommitSnapshot(catchUpCommit);

      runWithObserverDrainGuard(owner, () => {
        if (!activeBus.listeners.has(registration)) return;
        runEditorObserver(
          owner,
          'commit-listener',
          () => {
            registration.listener(catchUpCommit, catchUpSnapshot);
          },
          'EditorRuntime'
        );
      });
    }
  }

  let active = true;

  return () => {
    if (!active) return;
    active = false;
    activeBus.listeners.delete(registration);

    if (activeBus.listeners.size === 0 && activeBus.unsubscribe) {
      const stop = activeBus.unsubscribe;

      activeBus.unsubscribe = null;
      stop();
    }
  };
};
