import * as React from 'react';

import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  getSpeculativeLane,
  getSpeculativeLanes,
  subscribeSpeculativeLanes,
} from '../../core/speculative';
import type { SpeculativeLaneSnapshot } from '../../interfaces/speculative';
import { useOptionalEditor } from './use-plite-runtime';

const EMPTY_LANES: readonly SpeculativeLaneSnapshot[] = Object.freeze([]);
const NOOP_SUBSCRIBE = () => () => {};

/** Subscribe to all visible speculative lanes on the active or given editor. */
export function useSpeculativeLanes(
  editor?: EditorRuntimeCarrier
): readonly SpeculativeLaneSnapshot[] {
  const contextEditor = useOptionalEditor();
  const target = editor ?? contextEditor;

  const subscribe = React.useCallback(
    (onStoreChange: () => void) =>
      target ? subscribeSpeculativeLanes(target, onStoreChange) : () => {},
    [target]
  );

  const getSnapshot = React.useCallback(
    () => (target ? getSpeculativeLanes(target) : EMPTY_LANES),
    [target]
  );

  return React.useSyncExternalStore(
    target ? subscribe : NOOP_SUBSCRIBE,
    getSnapshot,
    getSnapshot
  );
}

/** Subscribe to one speculative lane by id on the active or given editor. */
export function useSpeculativeLane(
  id: string,
  editor?: EditorRuntimeCarrier
): SpeculativeLaneSnapshot | null {
  const lanes = useSpeculativeLanes(editor);
  const contextEditor = useOptionalEditor();
  const target = editor ?? contextEditor;

  return React.useMemo(() => {
    for (const lane of lanes) {
      if (lane.id === id) return lane;
    }

    return target ? getSpeculativeLane(target, id) : null;
  }, [id, lanes, target]);
}
