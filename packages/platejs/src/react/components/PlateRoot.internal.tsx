import React from 'react';

import { type RootKey, withMountedPresentation } from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { getPlateDecorationSources } from '../../internal/plugin/getPlateDecorationSources';
import { getPlateEditorInstanceKey } from '../internal/getPlateEditorInstanceKey';
import {
  PlateMountedView,
  PlateScopeContext,
  usePlateModel,
  usePlateRootModelRevision,
  usePlateRootMultiMainPane,
  usePlateRootReadOnly,
} from '../internal/plate-context';
import { EditorRoot, useEditorContext } from '../internal/plite-components';
import { useIsomorphicLayoutEffect } from '../internal/react-helpers';

const createPlateRootPaneState = () => {
  const claimToken = {};
  let latchedNested = false;
  let prevReusedOuter = false;

  return {
    claimToken,
    commit(reused: boolean) {
      prevReusedOuter = reused;
    },
    isLatchedNested: () => latchedNested,
    latchNested() {
      latchedNested = true;
    },
    wasReusedOuter: () => prevReusedOuter,
  };
};

/**
 * Plite runtime with Plate plugins.
 *
 * - Change callbacks
 * - `slots.wrapRoot`
 */
export function PlateRoot({
  children,
  editableRef: providedEditableRef,
  hasReadOnlyOverride = false,
  readOnly,
  reusedOuterRef,
  root,
  viewGeneration = 0,
}: {
  children: React.ReactNode;
  editableRef?: React.RefObject<HTMLDivElement | null>;
  hasReadOnlyOverride?: boolean;
  readOnly?: boolean;
  reusedOuterRef?: React.RefObject<boolean>;
  root?: RootKey;
  viewGeneration?: number;
}) {
  const emptyEditableRef = React.useRef<HTMLDivElement | null>(null);
  const editableRef = providedEditableRef ?? emptyEditableRef;
  const scope = React.use(PlateScopeContext);
  const { rootStore } = scope;
  const { editor } = usePlateModel();
  const modelReadOnly = usePlateRootReadOnly(rootStore);
  const modelRevision = usePlateRootModelRevision(rootStore);
  const rootView = useEditorContext();
  const [paneState] = React.useState(createPlateRootPaneState);
  const { claimToken } = paneState;
  const subscribedMultiMainPane = usePlateRootMultiMainPane(rootStore);
  const isMainRoot = root === undefined;
  const isMultiMainPane =
    subscribedMultiMainPane ||
    (isMainRoot && rootStore
      ? rootStore.noteMainPaneInRender(claimToken)
      : false);

  const eligibleForOuterRoot =
    !paneState.isLatchedNested() &&
    !hasReadOnlyOverride &&
    !isMultiMainPane &&
    viewGeneration === 0 &&
    isMainRoot &&
    rootStore != null &&
    rootView === rootStore.getOuterRootView() &&
    rootView.read.view.root() === undefined &&
    (readOnly === undefined || readOnly === modelReadOnly) &&
    getPlateEditorInstanceKey(rootView) === getPlateEditorInstanceKey(editor);

  const canReuseOuterRoot =
    eligibleForOuterRoot && rootStore.tryClaimOuterRootInRender(claimToken);

  if (!canReuseOuterRoot) {
    paneState.latchNested();
    rootStore?.releaseOuterRootRenderClaim(claimToken);
  }

  if (
    paneState.wasReusedOuter() &&
    !canReuseOuterRoot &&
    readOnly === false &&
    modelReadOnly &&
    rootStore
  ) {
    rootStore.markDeferredOuterLock();
  }

  React.useInsertionEffect(() => {
    paneState.commit(canReuseOuterRoot);
    if (reusedOuterRef) reusedOuterRef.current = canReuseOuterRoot;
    const releaseClaim = rootStore?.commitOuterRootClaim(
      claimToken,
      canReuseOuterRoot
    );

    return () => {
      if (reusedOuterRef) reusedOuterRef.current = false;
      releaseClaim?.();
    };
  }, [canReuseOuterRoot, claimToken, paneState, reusedOuterRef, rootStore]);

  useIsomorphicLayoutEffect(() => {
    if (!isMainRoot || !rootStore) return undefined;

    return rootStore.commitMainPane(claimToken);
  }, [claimToken, isMainRoot, rootStore]);

  const surfaceEditor = React.useMemo(
    () =>
      canReuseOuterRoot ? rootView : withMountedPresentation(editor, rootView),
    [canReuseOuterRoot, editor, rootView]
  );
  const decorations = React.useMemo(() => {
    void modelRevision;

    return canReuseOuterRoot
      ? undefined
      : getPlateDecorationSources<React.ReactNode>(editor);
  }, [canReuseOuterRoot, editor, modelRevision]);

  let rootContent = children;

  getPlateRuntime(editor).pluginCache.slots.wrapRoot.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    const WrapRoot =
      plugin.slots.wrapRoot ?? failInvariant('Expected value to be defined');

    rootContent = <WrapRoot editableRef={editableRef}>{rootContent}</WrapRoot>;
  });

  if (canReuseOuterRoot) {
    return (
      <PlateMountedView editableRef={editableRef}>
        {rootContent}
      </PlateMountedView>
    );
  }

  return (
    <EditorRoot
      editor={surfaceEditor}
      key={`${getPlateEditorInstanceKey(editor)}:${root ?? 'main'}`}
      decorations={decorations}
      readOnly={readOnly ?? modelReadOnly}
      root={root}
    >
      <PlateMountedView editableRef={editableRef}>
        {rootContent}
      </PlateMountedView>
    </EditorRoot>
  );
}
