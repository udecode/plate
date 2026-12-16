import { useCallback, useSyncExternalStore } from 'react';

import { BaseNonPrintingPlugin } from '../../../features/non-printing';
import { toReactPlugin, useOptionalEditor } from '../../react';

const EMPTY_SUBSCRIBE = () => () => {};
const RETURN_FALSE = () => false;

export const NonPrintingPlugin = toReactPlugin(BaseNonPrintingPlugin);

export type UseNonPrintingResult = Readonly<{
  enabled: boolean;
  installed: boolean;
  setEnabled: (enabled: boolean) => boolean;
  toggle: () => boolean;
}>;

/**
 * Subscribe to and control non-printing character visibility for the current
 * editor view. Returns `{ enabled: false, installed: false }` without throwing
 * when `NonPrintingPlugin` is not installed.
 */
export function useNonPrinting(): UseNonPrintingResult {
  const editor = useOptionalEditor();
  const plugin = editor?.plugin(NonPrintingPlugin);
  const installed = plugin?.installed ?? false;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!installed || !plugin) return EMPTY_SUBSCRIBE();
      return plugin.state.subscribe(onStoreChange);
    },
    [installed, plugin]
  );

  const getSnapshot = useCallback(
    () => (installed && plugin ? Boolean(plugin.state.get('enabled')) : false),
    [installed, plugin]
  );

  const enabled = useSyncExternalStore(subscribe, getSnapshot, RETURN_FALSE);

  const setEnabled = useCallback(
    (next: boolean): boolean => {
      if (!installed || !plugin) return false;
      if (typeof plugin.api.setEnabled === 'function') {
        return Boolean(plugin.api.setEnabled(next));
      }
      plugin.state.set('enabled', next);
      return next;
    },
    [installed, plugin]
  );

  const toggle = useCallback((): boolean => {
    if (!installed || !plugin) return false;
    if (typeof plugin.api.toggle === 'function') {
      return Boolean(plugin.api.toggle());
    }
    const next = !plugin.state.get('enabled');
    plugin.state.set('enabled', next);
    return next;
  }, [installed, plugin]);

  return { enabled, installed, setEnabled, toggle };
}
