import {
  definePlugin,
  type Editor,
  getPluginStore,
  hasPlugin,
  pluginOptions,
  pluginStoreFacet,
  provide,
  recordGet,
  recordSet,
  schemaContribution,
  type StateStore,
  valueOf,
} from '../core';
import { NOOP, type PaginationState } from './flow-types';
import {
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  PAGE_SETTINGS_FIELD_KEY,
  type PageSettings,
  pageSettingsCodec,
  tryDecodePageSettings,
} from './page-settings';

const readStoredPageSettings = (editor: Editor): PageSettings | null => {
  for (const set of ['shared-state', 'v4.registers'] as const) {
    const entry = recordGet(editor, set, PAGE_SETTINGS_FIELD_KEY);
    if (!entry || typeof entry !== 'object') continue;
    const raw = 'value' in entry ? entry.value : entry;
    const decoded = tryDecodePageSettings(
      raw && typeof raw === 'object' && 'value' in raw
        ? (raw as Readonly<{ value?: unknown }>).value
        : raw
    );
    if (decoded) return decoded;
  }
  const { meta } = valueOf(editor);
  if (meta && PAGE_SETTINGS_FIELD_KEY in meta) {
    return tryDecodePageSettings(meta[PAGE_SETTINGS_FIELD_KEY]);
  }
  return null;
};

function getPaginationStore(editor: Editor): StateStore<PaginationState> {
  const store = getPluginStore(editor, PaginationBasePlugin);
  const cur = store.get();
  if (
    cur.enabled === undefined ||
    cur.page === undefined ||
    cur.pageGap === undefined
  ) {
    const init = pluginOptions<{
      readonly initialState?: Partial<PaginationState>;
    }>(editor, 'pagination')?.initialState;
    store.set({
      enabled: cur.enabled ?? init?.enabled ?? true,
      page: cur.page ?? init?.page ?? DEFAULT_PAGE_SETTINGS,
      pageGap: cur.pageGap ?? init?.pageGap ?? DEFAULT_PAGE_GAP,
    });
  }
  return store;
}

/** Returns whether pagination layout is currently enabled on `editor`. */
export const paginationIsEnabled = (editor: Editor): boolean =>
  getPaginationStore(editor).get('enabled');

/** Enables or disables pagination layout on `editor`. */
export const paginationSetEnabled = (
  editor: Editor,
  enabled: boolean
): void => {
  getPaginationStore(editor).set('enabled', enabled);
};

/** Toggles pagination layout on `editor` and returns the new enabled state. */
export const paginationToggle = (editor: Editor): boolean => {
  const store = getPaginationStore(editor);
  const next = !store.get('enabled');
  store.set('enabled', next);
  return next;
};

/** Reads the active document page settings from `editor`. */
export function paginationGetPage(editor: Editor): PageSettings {
  return (
    readStoredPageSettings(editor) ??
    (hasPlugin(editor, 'pagination')
      ? getPaginationStore(editor).get('page')
      : DEFAULT_PAGE_SETTINGS)
  );
}

/** Validates and stores document page settings on `editor`. */
export function paginationSetPage(editor: Editor, page: PageSettings): void {
  if (editor.readOnly) return;
  const validated = pageSettingsCodec.decode(page);
  if (hasPlugin(editor, 'pagination')) {
    getPaginationStore(editor).set('page', validated);
  }
  editor.update((tx) => {
    recordSet(tx, 'shared-state', PAGE_SETTINGS_FIELD_KEY, {
      value: validated,
    });
  });
}

/** Returns the configured vertical gap (in px) between rendered pages on `editor`. */
export const paginationGetPageGap = (editor: Editor): number =>
  getPaginationStore(editor).get('pageGap');

/** Sets the vertical gap (in px) between rendered pages on `editor`. */
export const paginationSetPageGap = (editor: Editor, pageGap: number): void => {
  getPaginationStore(editor).set('pageGap', pageGap);
};

export const readPaginationPluginState = (
  editor: Editor | null
): PaginationState =>
  !editor || !hasPlugin(editor, 'pagination')
    ? { enabled: true, page: DEFAULT_PAGE_SETTINGS, pageGap: DEFAULT_PAGE_GAP }
    : {
        enabled: paginationIsEnabled(editor),
        page: paginationGetPage(editor),
        pageGap: paginationGetPageGap(editor),
      };

export function subscribePaginationPluginStore(
  editor: Editor | null,
  listener: () => void
): () => void {
  if (!editor) return NOOP;
  const unsubStore = hasPlugin(editor, 'pagination')
    ? getPaginationStore(editor).subscribe(() => listener())
    : null;
  const unsubCommit = editor.subscribe(() => listener());
  const unsubCfg = editor.onConfigure(() => listener());
  return () => {
    unsubStore?.();
    unsubCommit();
    unsubCfg();
  };
}

const INITIAL_PAGINATION_STATE: PaginationState = {
  enabled: true,
  page: DEFAULT_PAGE_SETTINGS,
  pageGap: DEFAULT_PAGE_GAP,
};

/** Base editor plugin registering pagination state and document page settings. */
export const PaginationBasePlugin = definePlugin({
  build: () => [
    schemaContribution({ records: { names: ['shared-state'] } }, 'pagination'),
    provide(pluginStoreFacet, {
      initialState: INITIAL_PAGINATION_STATE,
      key: 'pagination',
    }),
  ],
  key: 'pagination',
});
