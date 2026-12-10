import React, {
  Component,
  type ReactNode,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from 'react';

import type { EditorCommit } from '../..';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { getLastDeliveredCommitVersion } from '../../core/public-state';
import { useDecorationManager } from '../decoration-context';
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
  skipRootImperativeCommit = false,
}: {
  children?: ReactNode;
  runtime: EditableDOMRuntime;
  skipRootImperativeCommit?: boolean;
}) => {
  const decorationStore = useDecorationManager();
  useIsomorphicLayoutEffect(() => {
    runtime.externalText.setDecorationStore(decorationStore);
  }, [decorationStore, runtime]);
  const commitVersionStore = useMemo(
    () =>
      createVersionStore(
        getLastDeliveredCommitVersion(getEditorRuntimeOwner(runtime.editor))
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
      let lastDeliveredVersion = getLastDeliveredCommitVersion(
        getEditorRuntimeOwner(runtime.editor)
      );
      const deliverCommit = (commit: EditorCommit) => {
        if (!skipRootImperativeCommit) {
          runtime.externalText.commit(commit);
          if (runtime.tryImperativeRootCommit(commit)) {
            recordPliteReactRender({
              id: 'commit-fence-skip',
              kind: 'runtime-time',
            });
            return;
          }
        }
        const requiresReactCommit = runtime.requiresReactCommit(commit);

        recordPliteReactRender({
          id: requiresReactCommit ? 'commit-fence-render' : 'commit-fence-skip',
          kind: 'runtime-time',
        });
        if (!requiresReactCommit) return;

        commitVersionStore.setVersion(commit.version);
        listener();
      };
      const unsubscribe = skipRootImperativeCommit
        ? runtime.subscribeIslandCommitFence((commit) => {
            if (commit.version <= lastDeliveredVersion) return;
            lastDeliveredVersion = commit.version;
            deliverCommit(commit);
          })
        : getEditorRuntime(runtime.editor).subscribeFence((commit) => {
            if (commit.version <= lastDeliveredVersion) return;
            lastDeliveredVersion = commit.version;
            deliverCommit(commit);
          });
      const unsubscribeView = skipRootImperativeCommit
        ? () => {}
        : subscribeEditorViewState(runtime.editor, (change) => {
            if (change === 'authored') runtime.externalText.refreshAll();
          });
      return () => {
        unsubscribeView();
        unsubscribe();
        recordPliteReactRender({
          id: 'commit-fence-unsubscribe',
          kind: 'runtime-time',
        });
      };
    },
    [commitVersionStore, runtime, skipRootImperativeCommit]
  );
  const subscribeDecorations = useCallback(
    (listener: () => void) => {
      if (!decorationStore) return subscribeEmpty();
      recordPliteReactRender({
        id: 'decoration-fence-subscribe',
        kind: 'runtime-time',
      });
      const unsubscribe = decorationStore.subscribe((changedNodeKeys) => {
        if (!skipRootImperativeCommit) {
          runtime.externalText.decorationsChanged(changedNodeKeys);
        }
        const retained =
          !runtime.hasMountedUnretainedDecorationNodeKey(changedNodeKeys);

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
    [decorationStore, decorationVersionStore, runtime, skipRootImperativeCommit]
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
