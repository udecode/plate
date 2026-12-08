import { useInsertionEffect } from 'react';

import { useRebuildLine } from '../hooks/use-plite-node-ref';
import type { EditableDOMRuntime } from './editable-dom-runtime';
import type { RuntimeSelectionChangeHandler } from './runtime-selection-engine';

export const useRuntimeAndroidEngine = ({
  forceRender,
  onDOMSelectionChange,
  runtime,
  scheduleOnDOMSelectionChange,
}: {
  forceRender?: () => void;
  onDOMSelectionChange: RuntimeSelectionChangeHandler;
  runtime: EditableDOMRuntime;
  scheduleOnDOMSelectionChange: RuntimeSelectionChangeHandler;
}) => {
  const rebuildLine = useRebuildLine(runtime.editor);

  useInsertionEffect(() => {
    runtime.updateAndroidBridge({
      forceRender,
      onDOMSelectionChange,
      rebuildLine,
      scheduleOnDOMSelectionChange,
    });
  }, [
    forceRender,
    onDOMSelectionChange,
    rebuildLine,
    runtime,
    scheduleOnDOMSelectionChange,
  ]);
};
