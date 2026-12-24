import {
  definePlugin,
  type Editor,
  getPluginStore,
  pluginOptions,
  pluginStoreFacet,
  provide,
  recordsGet,
  type StateStore,
} from '../../../core';
import {
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  type PageSettings,
} from '../../../pagination';
import type { PaginationState } from './types';

const readInitialPaginationState = (editor: Editor): PaginationState => {
  const opts = pluginOptions<{
    readonly initialState?: Partial<PaginationState>;
  }>(editor, 'pagination');
  return {
    enabled: opts?.initialState?.enabled ?? true,
    page: opts?.initialState?.page ?? DEFAULT_PAGE_SETTINGS,
    pageGap: opts?.initialState?.pageGap ?? DEFAULT_PAGE_GAP,
  };
};

/** Returns the session-scoped pagination state store backing `PaginationPlugin` on `editor`. */
export function getPaginationStore(
  editor: Editor
): StateStore<PaginationState> {
  const store = getPluginStore<PaginationState>(editor, 'pagination');
  const cur = store.snapshot();
  if (
    cur.enabled === undefined ||
    cur.page === undefined ||
    cur.pageGap === undefined
  ) {
    const defaults = readInitialPaginationState(editor);
    store.set({
      enabled: cur.enabled ?? defaults.enabled,
      page: cur.page ?? defaults.page,
      pageGap: cur.pageGap ?? defaults.pageGap,
    });
  }
  return store;
}

/** Returns whether pagination layout is currently enabled on `editor`. */
export function paginationIsEnabled(editor: Editor): boolean {
  return getPaginationStore(editor).get('enabled');
}

/** Returns whether pagination layout is currently enabled on `editor`. */
export function paginationGetEnabled(editor: Editor): boolean {
  return paginationIsEnabled(editor);
}

/** Enables or disables pagination layout on `editor`. */
export function paginationSetEnabled(editor: Editor, enabled: boolean): void {
  getPaginationStore(editor).set('enabled', enabled);
}

/** Toggles pagination layout on `editor` and returns the new enabled state. */
export function paginationToggle(editor: Editor): boolean {
  const store = getPaginationStore(editor);
  const next = !store.get('enabled');
  store.set('enabled', next);
  return next;
}

/** Reads the active page settings for `PaginationPlugin` on `editor`. */
export function paginationGetPage(editor: Editor): PageSettings {
  const records = recordsGet(editor);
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
  return getPaginationStore(editor).get('page');
}

/** Stores updated page settings in shared state and plugin state on `editor`. */
export function paginationSetPage(editor: Editor, page: PageSettings): void {
  editor.tx((tx) => {
    tx.setRecord('shared-state', 'layout.page', { value: page });
  });
  getPaginationStore(editor).set('page', page);
}

/** Returns the configured vertical gap (in px) between rendered pages on `editor`. */
export function paginationGetPageGap(editor: Editor): number {
  return getPaginationStore(editor).get('pageGap');
}

/** Sets the vertical gap (in px) between rendered pages on `editor`. */
export function paginationSetPageGap(editor: Editor, pageGap: number): void {
  getPaginationStore(editor).set('pageGap', pageGap);
}

export const ReactPaginationBase = definePlugin({
  build: () => [
    provide(pluginStoreFacet, {
      initialState: {
        enabled: true,
        page: DEFAULT_PAGE_SETTINGS,
        pageGap: DEFAULT_PAGE_GAP,
      },
      key: 'pagination',
    }),
  ],
  key: 'pagination',
});
