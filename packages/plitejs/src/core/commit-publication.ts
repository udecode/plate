import type {
  AnyEditor,
  EditorCommit,
  EditorSnapshot,
  Value,
} from '../interfaces/editor';
import { getEditorCommitSnapshot } from './commit';
import { getEditorRuntimeOwner } from './editor-runtime';
import { runEditorObserver } from './lifecycle-error';
import { getLastCommit as editorGetLastCommit } from './public-state';

type PendingEditorCommit<V extends Value> = {
  commit: EditorCommit;
  snapshot: EditorSnapshot<V>;
};

type EditorCommitPublicationQueue<V extends Value> = {
  lastVersion: number;
  pending: Map<number, PendingEditorCommit<V>>;
  publishing: boolean;
};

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
  listeners: Set<PublishedCommitRegistration>;
  queue: EditorCommitPublicationQueue<Value>;
  unsubscribe: (() => void) | null;
};

const PUBLISHED_COMMIT_BUSES = new WeakMap<object, PublishedCommitBus>();

export const createEditorCommitPublicationQueue = <V extends Value>(
  lastVersion: number
): EditorCommitPublicationQueue<V> => ({
  lastVersion,
  pending: new Map(),
  publishing: false,
});

export const resetEditorCommitPublicationQueue = <V extends Value>(
  queue: EditorCommitPublicationQueue<V>,
  lastVersion: number
) => {
  queue.lastVersion = lastVersion;
  queue.pending.clear();
  queue.publishing = false;
};

const drainEditorCommitPublicationQueue = <V extends Value>(
  queue: EditorCommitPublicationQueue<V>,
  publish: (commit: EditorCommit, snapshot: EditorSnapshot<V>) => void,
  allowVersionGapStart = false
) => {
  let allowVersionGap = allowVersionGapStart;

  while (queue.pending.size > 0) {
    let nextVersion = queue.lastVersion + 1;
    let next = queue.pending.get(nextVersion);

    if (!next && allowVersionGap) {
      nextVersion = Math.min(...queue.pending.keys());
      next = queue.pending.get(nextVersion);
    }
    if (!next) break;

    queue.pending.delete(nextVersion);
    queue.lastVersion = nextVersion;
    publish(next.commit, next.snapshot);
    allowVersionGap = false;
  }
};

export const publishEditorCommitInVersionOrder = <V extends Value>(
  queue: EditorCommitPublicationQueue<V>,
  commit: EditorCommit,
  snapshot: EditorSnapshot<V>,
  publish: (commit: EditorCommit, snapshot: EditorSnapshot<V>) => void,
  options: { allowVersionGap?: boolean } = {}
) => {
  if (commit.version <= queue.lastVersion) return;

  queue.pending.set(commit.version, { commit, snapshot });
  if (queue.publishing) return;

  queue.publishing = true;

  try {
    drainEditorCommitPublicationQueue(
      queue,
      publish,
      options.allowVersionGap ?? false
    );
  } finally {
    queue.publishing = false;
  }
};

/**
 * Subscribe to version-ordered commits published by an editor's owning runtime
 * through one shared bus per runtime owner.
 *
 * @internal
 */
export const subscribePublishedCommits = <V extends Value = Value>(
  editor: AnyEditor<V>,
  listener: PublishedCommitListener<V>,
  options: SubscribePublishedCommitsOptions = {}
): (() => void) => {
  const owner = getEditorRuntimeOwner(editor);
  let bus = PUBLISHED_COMMIT_BUSES.get(owner);

  if (!bus) {
    bus = {
      listeners: new Set(),
      queue: createEditorCommitPublicationQueue<Value>(
        editorGetLastCommit(owner)?.version ?? 0
      ),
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
    resetEditorCommitPublicationQueue(
      activeBus.queue,
      editorGetLastCommit(owner)?.version ?? 0
    );

    activeBus.unsubscribe = owner.subscribeCommit((commit, snapshot) => {
      publishEditorCommitInVersionOrder(
        activeBus.queue,
        commit,
        snapshot,
        notifyAll,
        { allowVersionGap: false }
      );
    });
  }

  if (options.catchUpFromVersion !== undefined) {
    const latestCommit = editorGetLastCommit(owner);

    if (
      latestCommit &&
      latestCommit.version > options.catchUpFromVersion &&
      activeBus.listeners.has(registration)
    ) {
      const latestSnapshot = getEditorCommitSnapshot(latestCommit);

      if (activeBus.queue.publishing) {
        if (latestCommit.version <= activeBus.queue.lastVersion) {
          runEditorObserver(
            owner,
            'commit-listener',
            () => {
              registration.listener(latestCommit, latestSnapshot);
            },
            'EditorRuntime'
          );
        }
      } else {
        activeBus.queue.publishing = true;

        try {
          runEditorObserver(
            owner,
            'commit-listener',
            () => {
              registration.listener(latestCommit, latestSnapshot);
            },
            'EditorRuntime'
          );
          drainEditorCommitPublicationQueue(activeBus.queue, notifyAll, false);
        } finally {
          activeBus.queue.publishing = false;
        }
      }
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
