import React from 'react';

import {
  getInternalEditorRuntimeOwner,
  type RootKey,
  setEditorReadOnly,
  withMountedPresentation,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { getPlateDecorationSources } from '../../internal/plugin/getPlateDecorationSources';
import { getPlateEditorInstanceKey } from '../internal/getPlateEditorInstanceKey';
import {
  PlateMountedView,
  usePlateModel,
  usePlateModelReadOnly,
} from '../internal/plate-context';
import { EditorRoot, useEditorContext } from '../internal/plite-components';
import { usePlateModelRevision } from '../internal/usePlateModelRevision';

/**
 * Plite runtime with Plate plugins.
 *
 * - Change callbacks
 * - `slots.wrapRoot`
 */
const CLAIMED_OUTER_ROOT = new WeakMap<object, object>();

export function PlateRoot({
  children,
  editableRef: providedEditableRef,
  followsRootLock = true,
  readOnly,
  retiringRef,
  root,
}: {
  children: React.ReactNode;
  editableRef?: React.RefObject<HTMLDivElement | null>;
  followsRootLock?: boolean;
  readOnly?: boolean;
  retiringRef?: React.RefObject<boolean>;
  root?: RootKey;
}) {
  const emptyEditableRef = React.useRef<HTMLDivElement | null>(null);
  const [claimToken] = React.useState(() => ({}));
  const editableRef = providedEditableRef ?? emptyEditableRef;
  const model = usePlateModel();
  const { editor } = model;
  const modelReadOnly = usePlateModelReadOnly(model);
  const modelRevision = usePlateModelRevision(editor);
  const rootView = useEditorContext();
  const currentClaim = CLAIMED_OUTER_ROOT.get(rootView);
  const canReuseOuterRoot =
    followsRootLock &&
    root === undefined &&
    rootView.read.view.root() === undefined &&
    (readOnly === undefined || readOnly === modelReadOnly) &&
    getInternalEditorRuntimeOwner(rootView) ===
      getInternalEditorRuntimeOwner(editor) &&
    (currentClaim === undefined || currentClaim === claimToken);

  if (canReuseOuterRoot && currentClaim === undefined) {
    CLAIMED_OUTER_ROOT.set(rootView, claimToken);
  }

  React.useInsertionEffect(() => {
    if (!canReuseOuterRoot) return undefined;
    CLAIMED_OUTER_ROOT.set(rootView, claimToken);

    return () => {
      if (CLAIMED_OUTER_ROOT.get(rootView) === claimToken) {
        CLAIMED_OUTER_ROOT.delete(rootView);
      }
      if (retiringRef?.current) {
        retiringRef.current = false;
        setEditorReadOnly(rootView, true);
      }
    };
  }, [canReuseOuterRoot, claimToken, retiringRef, rootView]);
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
