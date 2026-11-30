import { getPlacementGeneration } from '../../core/view-carets';
import type { DOMPhaseScheduler } from '../../dom/internal';
import { useIsomorphicLayoutEffect } from '../hooks/use-isomorphic-layout-effect';
import type { ReactRuntimeEditor } from '../plugin/react-editor';
import { resolveEditableImplicitTarget } from './input-controller';
import {
  type EditableInputController,
  getDeferredSelectionWriteStatus,
} from './input-state';
import { setEditorTargetRuntime } from './runtime-editor-api';

export const useRuntimeTargetBridge = ({
  domPhaseScheduler,
  editor,
  inputController,
  rootRef,
  syncDOMSelectionToEditor,
}: {
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  inputController: EditableInputController;
  rootRef: Readonly<{ current: HTMLElement | null }>;
  syncDOMSelectionToEditor: () => void;
}) => {
  useIsomorphicLayoutEffect(() => {
    setEditorTargetRuntime(editor, {
      resolveImplicitTarget(_editor, request) {
        return resolveEditableImplicitTarget({
          editor,
          inputController,
          request,
          scheduleSelectionSync: (callback) => {
            const receipt = getPlacementGeneration(editor);

            domPhaseScheduler.schedule(
              'selection-repair',
              'implicit-target-selection-sync',
              () => {
                if (
                  getDeferredSelectionWriteStatus({
                    editable: rootRef.current,
                    editor,
                    inputController,
                    receipt,
                  }) !== 'ready'
                ) {
                  return;
                }
                callback();
              },
              { timing: 'timeout' }
            );
          },
          syncDOMSelectionToEditor,
        });
      },
    });

    return () => {
      setEditorTargetRuntime(editor, null);
    };
  }, [
    domPhaseScheduler,
    editor,
    inputController,
    rootRef,
    syncDOMSelectionToEditor,
  ]);
};
