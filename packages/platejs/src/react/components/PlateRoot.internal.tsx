import React from 'react';

import {
  isAuthoredPreview,
  type RootKey,
  withMountedPresentation,
} from '../../facade';
import { failInvariant } from '../../internal/failInvariant';
import {
  getCompiledPlatePlugin,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { getPlateDecorationSources } from '../../internal/plugin/getPlateDecorationSources';
import { isEditOnly } from '../../internal/plugin/isEditOnlyDisabled';
import { getPlateEditorInstanceKey } from '../internal/getPlateEditorInstanceKey';
import {
  PlateModelRevisionContext,
  PlateMountedView,
  PlateReadOnlyContext,
  usePlateModel,
} from '../internal/plate-context';
import { EditorRoot, useEditorContext } from '../internal/plite-components';
import { useNavigationRangeDecorationSource } from '../plugins/navigation-feedback/NavigationFeedbackPlugin';

/**
 * Plite runtime with Plate plugins.
 *
 * - Change callbacks
 * - `slots.wrapRoot`
 */
export function PlateRoot({
  children,
  editableRef: providedEditableRef,
  readOnly,
  root,
}: {
  children: React.ReactNode;
  editableRef?: React.RefObject<HTMLDivElement | null>;
  readOnly?: boolean;
  root?: RootKey;
}) {
  const emptyEditableRef = React.useRef<HTMLDivElement | null>(null);
  const editableRef = providedEditableRef ?? emptyEditableRef;
  const { editor } = usePlateModel();
  const modelReadOnly = React.use(PlateReadOnlyContext);
  const rootView = useEditorContext();
  // Each EditorContent owns its own nested Plite EditorRoot surface view so
  // multi-pane main roots, readOnly overrides, and Ink siblings stay isolated
  // without render-time claiming or subtree remounts on readOnly toggles.
  const surfaceEditor = React.useMemo(
    () => withMountedPresentation(editor, rootView),
    [editor, rootView]
  );
  const modelRevision = React.use(PlateModelRevisionContext);
  const effectiveReadOnly = readOnly ?? modelReadOnly;
  const navPlugin = getCompiledPlatePlugin(editor, 'navigation');
  const navRangeEnabled = Boolean(
    navPlugin &&
    !isEditOnly(
      effectiveReadOnly ||
        isAuthoredPreview(surfaceEditor) ||
        surfaceEditor.read.view.isBlocksReadOnly(),
      navPlugin,
      'render'
    )
  );
  const navRangeSource = useNavigationRangeDecorationSource(
    editor,
    editableRef,
    navRangeEnabled
  );
  const decorations = React.useMemo(() => {
    void modelRevision;

    const base = getPlateDecorationSources<React.ReactNode>(editor);

    return navRangeSource ? [...base, navRangeSource] : base;
  }, [editor, modelRevision, navRangeSource]);

  let rootContent = children;

  getPlateRuntime(editor).pluginCache.slots.wrapRoot.forEach((name) => {
    const plugin =
      getCompiledPlatePlugin(editor, name) ??
      failInvariant('Expected value to be defined');
    const WrapRoot =
      plugin.slots.wrapRoot ?? failInvariant('Expected value to be defined');

    rootContent = <WrapRoot editableRef={editableRef}>{rootContent}</WrapRoot>;
  });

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
