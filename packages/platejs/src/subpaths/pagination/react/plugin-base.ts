import { definePlugin } from '../../../core';
import {
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  type PageSettings,
} from '../../../pagination';

export const ReactPaginationBase = definePlugin({
  api: ({ editor, state }) => ({
    getEnabled: (): boolean => state.get('enabled'),
    getPage: (): PageSettings => {
      const records = editor.read.records();
      const shared = records['shared-state'] as
        | Readonly<Record<string, unknown>>
        | undefined;
      const stored = shared?.['layout.page'];
      if (stored && typeof stored === 'object') {
        const unwrapped =
          'value' in stored &&
          (stored as { readonly value?: unknown }).value &&
          typeof (stored as { readonly value?: unknown }).value === 'object'
            ? (stored as { readonly value: PageSettings }).value
            : (stored as PageSettings);
        return unwrapped;
      }
      return state.get('page');
    },
    getPageGap: (): number => state.get('pageGap'),
    isEnabled: (): boolean => state.get('enabled'),
    setEnabled: (enabled: boolean): void => {
      state.set('enabled', enabled);
    },
    setPage: (page: PageSettings): void => {
      editor.tx((tx) => {
        tx.setRecord('shared-state', 'layout.page', { value: page });
      });
      state.set('page', page);
    },
    setPageGap: (pageGap: number): void => {
      state.set('pageGap', pageGap);
    },
    toggle: (): boolean => {
      const next = !state.get('enabled');
      state.set('enabled', next);
      return next;
    },
  }),
  key: 'pagination',
  stateFields: () => ({
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  }),
});
