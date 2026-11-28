import React, {
  Component,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type { EditorCommit } from '../..';
import { getEditorRuntime } from '../../core/editor-runtime';
import { DecorationContext } from '../decoration-context';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { subscribeEditorViewState } from '../editable/runtime-editor-api';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { recordPliteReactRender } from '../render-profiler';

const subscribeEmpty = () => () => {};
const getEmptyDecorationVersion = () => 0;

const createVersionStore = (initialVersion: number) => {
  let version = initialVersion;

  return {
    getSnapshot: () => version,
    setVersion: (nextVersion: number) => {
      version = nextVersion;
    },
  };
};

// oxlint-disable-next-line react/prefer-function-component -- [P0 React lifecycle] getSnapshotBeforeUpdate has no function-component equivalent.
class EditableDOMCommitFenceComponent extends Component<
  {
    children?: ReactNode;
    runtime: EditableDOMRuntime;
  } & {
    commitVersion: number;
    decorationVersion: number;
  }
> {
  componentDidMount() {
    this.props.runtime.completeReactCommit();
  }

  getSnapshotBeforeUpdate() {
    this.props.runtime.prepareReactCommit();

    return null;
  }

  componentDidUpdate() {
    this.props.runtime.completeReactCommit();
  }

  render() {
    return this.props.children;
  }
}

export const EditableDOMCommitFence = ({
  children,
  runtime,
}: {
  children?: ReactNode;
  runtime: EditableDOMRuntime;
}) => {
  const decorationStore = useContext(DecorationContext);
  useIsomorphicLayoutEffect(() => {
    runtime.externalText.setDecorationStore(decorationStore);
  }, [decorationStore, runtime]);
  const commitVersionStore = useMemo(
    () =>
      createVersionStore(
        runtime.editor.read((state) => state.lastCommit()?.version ?? 0)
      ),
    [runtime]
  );
  const decorationVersionStore = useMemo(
    () => createVersionStore(decorationStore?.getVersion() ?? 0),
    [decorationStore]
  );
  const subscribeCommit = useCallback(
    (listener: () => void) => {
      recordPliteReactRender({
        id: 'commit-fence-subscribe',
        kind: 'runtime-time',
      });
      let lastDeliveredVersion = runtime.editor.read(
        (state) => state.lastCommit()?.version ?? 0
      );
      const pendingCommits = new Map<number, EditorCommit>();
      const deliverCommit = (commit: EditorCommit) => {
        runtime.externalText.commit(commit);
        const requiresReactCommit = runtime.requiresReactCommit(commit);

        recordPliteReactRender({
          id: requiresReactCommit ? 'commit-fence-render' : 'commit-fence-skip',
          kind: 'runtime-time',
        });
        if (!requiresReactCommit) return;

        commitVersionStore.setVersion(commit.version);
        listener();
      };
      // The provider's decoration source and runtime listeners run before this
      // view's fence. Buffer out-of-order re-entrant commits until earlier
      // versions arrive so fence delivery stays behind provider publication.
      const unsubscribe = getEditorRuntime(runtime.editor).subscribeFence(
        (commit) => {
          if (commit.version <= lastDeliveredVersion) return;
          if (commit.version > lastDeliveredVersion + 1) {
            pendingCommits.set(commit.version, commit);
            return;
          }

          let next: EditorCommit | undefined = commit;

          while (next) {
            lastDeliveredVersion = next.version;
            deliverCommit(next);
            next = pendingCommits.get(lastDeliveredVersion + 1);
            if (next) pendingCommits.delete(next.version);
          }
        }
      );
      const unsubscribeView = subscribeEditorViewState(
        runtime.editor,
        (change) => {
          if (change === 'authored') runtime.externalText.refreshAll();
        }
      );
      return () => {
        pendingCommits.clear();
        unsubscribeView();
        unsubscribe();
        recordPliteReactRender({
          id: 'commit-fence-unsubscribe',
          kind: 'runtime-time',
        });
      };
    },
    [commitVersionStore, runtime]
  );
  const subscribeDecorations = useCallback(
    (listener: () => void) => {
      if (!decorationStore) return subscribeEmpty();
      recordPliteReactRender({
        id: 'decoration-fence-subscribe',
        kind: 'runtime-time',
      });
      const unsubscribe = decorationStore.subscribe((changedNodeKeys) => {
        runtime.externalText.decorationsChanged(changedNodeKeys);
        const retained = runtime.retainsEveryTextFlowNodeKey(changedNodeKeys);

        recordPliteReactRender({
          id: retained ? 'decoration-fence-skip' : 'decoration-fence-render',
          kind: 'runtime-time',
        });
        if (retained) return;

        decorationVersionStore.setVersion(decorationStore.getVersion());
        listener();
      });
      return () => {
        unsubscribe();
        recordPliteReactRender({
          id: 'decoration-fence-unsubscribe',
          kind: 'runtime-time',
        });
      };
    },
    [decorationStore, decorationVersionStore, runtime]
  );
  const commitVersion = useSyncExternalStore(
    subscribeCommit,
    commitVersionStore.getSnapshot,
    commitVersionStore.getSnapshot
  );
  const decorationVersion = useSyncExternalStore(
    decorationStore ? subscribeDecorations : subscribeEmpty,
    decorationStore
      ? decorationVersionStore.getSnapshot
      : getEmptyDecorationVersion,
    decorationStore
      ? decorationVersionStore.getSnapshot
      : getEmptyDecorationVersion
  );

  return (
    <EditableDOMCommitFenceComponent
      commitVersion={commitVersion}
      decorationVersion={decorationVersion}
      runtime={runtime}
    >
      {children}
    </EditableDOMCommitFenceComponent>
  );
};
