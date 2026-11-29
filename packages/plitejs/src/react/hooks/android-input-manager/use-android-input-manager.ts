import { useEffect, useMemo, useSyncExternalStore } from 'react';

import type { EditableDOMRuntime } from '../../editable/editable-dom-runtime';
import type { ReactRuntimeEditor } from '../../plugin/react-editor';
import { useEditorContext } from '../use-editor-context';
import { useIsomorphicLayoutEffect } from '../use-isomorphic-layout-effect';
import {
  type CreateAndroidInputManagerOptions,
  createAndroidInputManager,
} from './android-input-manager';

type UseAndroidInputManagerOptions = Omit<
  CreateAndroidInputManagerOptions,
  'editor'
>;

export const useAndroidInputManagerForEditor = (
  editor: ReactRuntimeEditor,
  {
    forceRender,
    inputController,
    onDOMSelectionChange,
    receivedUserInput,
    rebuildLine,
    runPaste,
    scheduleOnDOMSelectionChange,
    scheduleTask,
  }: UseAndroidInputManagerOptions,
  enabled = true
) => {
  const inputManager = useMemo(
    () =>
      enabled
        ? createAndroidInputManager({
            editor,
            forceRender,
            inputController,
            onDOMSelectionChange,
            receivedUserInput,
            rebuildLine,
            runPaste,
            scheduleOnDOMSelectionChange,
            scheduleTask,
          })
        : null,
    [
      editor,
      enabled,
      forceRender,
      inputController,
      onDOMSelectionChange,
      receivedUserInput,
      rebuildLine,
      runPaste,
      scheduleOnDOMSelectionChange,
      scheduleTask,
    ]
  );

  useIsomorphicLayoutEffect(() => {
    if (!inputManager) return undefined;

    const stopCommits = editor.subscribeCommit(inputManager.handleCommit);

    return () => {
      try {
        inputManager.prepareDOMTeardown();
      } finally {
        stopCommits();
      }
    };
  }, [editor, inputManager]);

  useEffect(() => {
    inputManager?.flush();
  }, [inputManager]);

  return inputManager;
};

export const useAndroidInputManager = (
  options: UseAndroidInputManagerOptions,
  runtime: EditableDOMRuntime
) => {
  const editor = useEditorContext();
  const enabled = useSyncExternalStore(
    runtime.subscribeHostFacts,
    () => runtime.isAndroidHost,
    () => false
  );

  return useAndroidInputManagerForEditor(
    editor,
    { ...options, runPaste: runtime.runPaste },
    enabled
  );
};
