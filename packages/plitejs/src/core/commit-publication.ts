import type {
  AnyEditor,
  EditorCommit,
  EditorSnapshot,
  Value,
} from '../interfaces/editor';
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

type PublishedCommitBus = {
  listeners: Set<PublishedCommitListener>;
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
    let allowVersionGap = options.allowVersionGap ?? false;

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
  listener: PublishedCommitListener<V>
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

  const typedListener = listener as PublishedCommitListener;
  const wasEmpty = bus.listeners.size === 0;

  bus.listeners.add(typedListener);

  if (wasEmpty) {
    resetEditorCommitPublicationQueue(
      bus.queue,
      editorGetLastCommit(owner)?.version ?? 0
    );
    const activeBus = bus;

    activeBus.unsubscribe = owner.subscribeCommit((commit, snapshot) => {
      publishEditorCommitInVersionOrder(
        activeBus.queue,
        commit,
        snapshot,
        (nextCommit, nextSnapshot) => {
          for (const currentListener of [...activeBus.listeners]) {
            if (!activeBus.listeners.has(currentListener)) continue;
            runEditorObserver(
              owner,
              'commit-listener',
              () => {
                currentListener(nextCommit, nextSnapshot);
              },
              'EditorRuntime'
            );
          }
        },
        { allowVersionGap: false }
      );
    });
  }

  let active = true;

  return () => {
    if (!active) return;
    active = false;
    bus.listeners.delete(typedListener);

    if (bus.listeners.size === 0 && bus.unsubscribe) {
      const stop = bus.unsubscribe;

      bus.unsubscribe = null;
      stop();
    }
  };
};
