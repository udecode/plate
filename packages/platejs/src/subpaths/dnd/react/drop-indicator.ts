import { useContext, useCallback, useSyncExternalStore } from 'react';

import {
  type DropIndicator,
  subscribeDropIndicator,
  readDropIndicator,
} from '../../../dom/drag-registry';
import { NOOP } from '../../../react/dom-state';
import { ViewEditableContext } from '../../../react/plate-view';
import { useOptionalEditor as useCoreOptionalEditor } from '../../../react/primitives';

/** Subscribes to the active low-level DOM drop indicator for the editor. */
export function useDropIndicator(): DropIndicator | null {
  const viewEditable = useContext(ViewEditableContext);
  const editor = useCoreOptionalEditor();
  const target: object | null = viewEditable ?? editor;
  const subscribe = useCallback(
    (listener: () => void) =>
      target ? subscribeDropIndicator(target, listener) : NOOP,
    [target]
  );
  return useSyncExternalStore(
    subscribe,
    () => (target ? readDropIndicator(target) : null),
    () => null
  );
}
