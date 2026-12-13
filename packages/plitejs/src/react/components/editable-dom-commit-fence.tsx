import React, {
  Component,
  type ReactNode,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { EditorCommit } from '../..';
import { getLastDeliveredCommitVersion } from '../../core/commit-observers';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { clearDOMNodeMapDirty } from '../../dom/internal';
import { useDecorationManager } from '../decoration-context';
import type { EditableDOMRuntime } from '../editable/editable-dom-runtime';
import { subscribeEditorViewState } from '../editable/runtime-editor-api';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import { recordPliteReactRender } from '../render-profiler';

const subscribeEmpty = () => () => {};
const getEmptyDecorationVersion = () => 0;
const recordFenceTime = (id: string) =>
  recordPliteReactRender({ id, kind: 'runtime-time' });

// oxlint-disable-next-line react/prefer-function-component -- [P0 React lifecycle] getSnapshotBeforeUpdate has no function-component equivalent.
export class EditableDOMHostCommitFence extends Component<
  {
    activeOnly?: boolean;
    children?: ReactNode;
    commitVersion?: number;
    decorationVersion?: number;
    runtime: EditableDOMRuntime;
  },
  Record<string, never>,
  EditableDOMRuntime | null
> {
  componentDidMount() {
    if (!this.props.activeOnly) this.props.runtime.completeReactCommit();
  }

  componentWillUnmount() {
    this.props.runtime.restorePrunedLineBeforeUnbind();
  }

  getSnapshotBeforeUpdate(prevProps: {
    activeOnly?: boolean;
    runtime: EditableDOMRuntime;
  }) {
    const { activeOnly, runtime } = this.props;
    const rt = activeOnly ? prevProps.runtime : runtime;

    return rt.prepareReactCommit(activeOnly) ? rt : null;
  }

  componentDidUpdate(
    _prevProps: unknown,
    _prevState: unknown,
    prepared: EditableDOMRuntime | null
  ) {
    const { activeOnly, runtime } = this.props;

    (activeOnly ? prepared : runtime)?.completeReactCommit(Boolean(activeOnly));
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
  const commitVersionRef = useRef(0);
  const decorationVersionRef = useRef(0);
  const subscribeCommit = useCallback(
    (listener: () => void) => {
      recordFenceTime('commit-fence-subscribe');
      let lastDeliveredVersion = getLastDeliveredCommitVersion(
        getEditorRuntimeOwner(runtime.editor)
      );
      const onCommit = (commit: EditorCommit) => {
        if (commit.version <= lastDeliveredVersion) return;
        lastDeliveredVersion = commit.version;
        if (!skipRootImperativeCommit) {
          runtime.externalText.commit(commit);
          if (runtime.tryImperativeRootCommit(commit)) {
            recordFenceTime('commit-fence-skip');
            return;
          }
        }
        const requiresReactCommit = runtime.requiresReactCommit(commit);

        recordFenceTime(
          requiresReactCommit ? 'commit-fence-render' : 'commit-fence-skip'
        );
        if (!requiresReactCommit) {
          if (!skipRootImperativeCommit) {
            clearDOMNodeMapDirty(runtime.editor);
          }

          return;
        }

        commitVersionRef.current += 1;
        listener();
      };
      const unsubscribe = skipRootImperativeCommit
        ? runtime.subscribeIslandCommitFence(onCommit)
        : getEditorRuntime(runtime.editor).subscribeFence(onCommit);
      const unsubscribeView = skipRootImperativeCommit
        ? () => {}
        : subscribeEditorViewState(runtime.editor, (change) => {
            if (change === 'authored') runtime.externalText.refreshAll();
          });
      return () => {
        unsubscribeView();
        unsubscribe();
        recordFenceTime('commit-fence-unsubscribe');
      };
    },
    [runtime, skipRootImperativeCommit]
  );
  const subscribeDecorations = useCallback(
    (listener: () => void) => {
      if (!decorationStore) return subscribeEmpty();
      recordFenceTime('decoration-fence-subscribe');
      const unsubscribe = decorationStore.subscribe((changedNodeKeys) => {
        if (!skipRootImperativeCommit) {
          runtime.externalText.decorationsChanged(changedNodeKeys);
        }
        const retained =
          !runtime.hasMountedUnretainedDecorationNodeKey(changedNodeKeys);

        recordFenceTime(
          retained ? 'decoration-fence-skip' : 'decoration-fence-render'
        );
        if (retained) return;

        decorationVersionRef.current += 1;
        listener();
      });
      return () => {
        unsubscribe();
        recordFenceTime('decoration-fence-unsubscribe');
      };
    },
    [decorationStore, runtime, skipRootImperativeCommit]
  );
  const getCommitSnapshot = () => commitVersionRef.current;
  const commitVersion = useSyncExternalStore(
    subscribeCommit,
    getCommitSnapshot,
    getCommitSnapshot
  );
  const getDecoSnapshot = decorationStore
    ? () => decorationVersionRef.current
    : getEmptyDecorationVersion;
  const decorationVersion = useSyncExternalStore(
    decorationStore ? subscribeDecorations : subscribeEmpty,
    getDecoSnapshot,
    getDecoSnapshot
  );

  return (
    <EditableDOMHostCommitFence
      commitVersion={commitVersion}
      decorationVersion={decorationVersion}
      runtime={runtime}
    >
      {children}
    </EditableDOMHostCommitFence>
  );
};
