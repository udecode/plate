import { type ReactNode, useCallback, useSyncExternalStore } from 'react';

import {
  BaseNonPrintingPlugin,
  collectNonPrintingEntryDecorations,
  DEFAULT_NON_PRINTING_SYMBOLS,
  type NonPrintingSymbols,
  resolveNonPrintingSymbols,
} from '../../../features/non-printing/lib';
import { toReactPlugin, useOptionalEditor } from '../../core';

const EMPTY_SUBSCRIBE = () => () => {};
const RETURN_FALSE = () => false;
const RENDER_EMPTY_WIDGET = (): ReactNode => null;

/**
 * React plugin for toggling view-only non-printing formatting marks.
 * Renders zero-shift inline and block widget decorations for paragraph endings
 * and manual breaks alongside text mark decorations for spaces, non-breaking
 * spaces, tabs, and soft line breaks.
 */
export const NonPrintingPlugin = toReactPlugin(
  BaseNonPrintingPlugin,
  ({ store }) => {
    let cachedOverride: Partial<NonPrintingSymbols> | undefined;
    let cachedSymbols: NonPrintingSymbols = DEFAULT_NON_PRINTING_SYMBOLS;

    const getSymbols = (): NonPrintingSymbols => {
      const override = store.get('symbols');

      if (override !== cachedOverride) {
        cachedOverride = override;
        cachedSymbols = resolveNonPrintingSymbols(override);
      }

      return cachedSymbols;
    };

    return {
      decorate: {
        static: false,
        observe: ({ editor: view, refresh }) => {
          const plugin = view.plugin(BaseNonPrintingPlugin);
          let previousEnabled = plugin.api.isEnabled();
          let previousSymbols = store.get('symbols');

          const unsubscribeView = plugin.viewStore.subscribe(() => {
            const nextEnabled = plugin.api.isEnabled();

            if (nextEnabled === previousEnabled) return;
            previousEnabled = nextEnabled;
            refresh({ nodeKeys: 'all' });
          });

          const unsubscribeStore = store.subscribe(() => {
            const nextEnabled = plugin.api.isEnabled();
            const nextSymbols = store.get('symbols');
            const enabledChanged = nextEnabled !== previousEnabled;
            const symbolsChanged = nextSymbols !== previousSymbols;

            previousEnabled = nextEnabled;
            previousSymbols = nextSymbols;

            if (enabledChanged || (symbolsChanged && nextEnabled)) {
              refresh({ nodeKeys: 'all' });
            }
          });

          return () => {
            unsubscribeView();
            unsubscribeStore();
          };
        },
        read: ({ editor: view, entry }) => {
          if (!view.plugin(BaseNonPrintingPlugin).api.isEnabled()) {
            return [];
          }

          return collectNonPrintingEntryDecorations(
            view,
            entry,
            getSymbols(),
            RENDER_EMPTY_WIDGET
          );
        },
      },
    };
  }
);

/**
 * Subscribe to and control non-printing character visibility for the current
 * editor view. Returns `{ enabled: false, installed: false }` without throwing
 * when `NonPrintingPlugin` is not installed.
 */
export const useNonPrinting = (): Readonly<{
  enabled: boolean;
  installed: boolean;
  setEnabled: (enabled: boolean) => boolean;
  toggle: () => boolean;
}> => {
  const editor = useOptionalEditor();
  const plugin = editor?.plugin(NonPrintingPlugin);
  const installed = plugin?.installed ?? false;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!installed || !plugin) return EMPTY_SUBSCRIBE();

      const unsubscribeView = plugin.viewStore.subscribe(onStoreChange);
      const unsubscribeStore = plugin.store.subscribe(onStoreChange);

      return () => {
        unsubscribeView();
        unsubscribeStore();
      };
    },
    [installed, plugin]
  );

  const getSnapshot = useCallback(
    () => (installed && plugin ? plugin.api.isEnabled() : false),
    [installed, plugin]
  );

  const enabled = useSyncExternalStore(subscribe, getSnapshot, RETURN_FALSE);

  const setEnabled = useCallback(
    (next: boolean) =>
      installed && plugin ? plugin.api.setEnabled(next) : false,
    [installed, plugin]
  );

  const toggle = useCallback(
    () => (installed && plugin ? plugin.api.toggle() : false),
    [installed, plugin]
  );

  return { enabled, installed, setEnabled, toggle };
};
