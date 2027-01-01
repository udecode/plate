import {
  definePlugin,
  type Editor,
  getPluginStore,
  hasPlugin,
  pluginStoreFacet,
  provide,
  recordGet,
  recordSet,
  type StateStore,
} from '../core';
import { schemaFacet } from '../core/schema';
import {
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  decodeStoredPageSettings,
  PAGE_SETTINGS_FIELD_KEY,
  type PageSettings,
  pageSettingsCodec,
} from './page-settings';

/** What the pagination plugin keeps: whether pages show, the paper of a document that says none, and the gap. */
export type PaginationState = {
  enabled: boolean;
  page: PageSettings;
  pageGap: number;
};

const INITIAL_STATE: Readonly<PaginationState> = Object.freeze({
  enabled: true,
  page: DEFAULT_PAGE_SETTINGS,
  pageGap: DEFAULT_PAGE_GAP,
});

/** The settings of the last record that was read. It is a new object after each change. */
const decoded = new WeakMap<object, PageSettings | null>();
const decodeStored = (entry: unknown): PageSettings | null => {
  if (!entry || typeof entry !== 'object') return null;
  let page = decoded.get(entry);
  if (page === undefined) {
    decoded.set(entry, (page = decodeStoredPageSettings(entry)));
  }
  return page;
};
const readStoredPageSettings = (editor: Editor): PageSettings | null =>
  decodeStored(recordGet(editor, 'shared-state', PAGE_SETTINGS_FIELD_KEY)) ??
  decodeStored(recordGet(editor, 'v4.registers', PAGE_SETTINGS_FIELD_KEY)) ??
  // An older document has them in its `meta`.
  decodeStored(editor.state.doc.meta()?.[PAGE_SETTINGS_FIELD_KEY]);

/** The store that holds `PaginationState`, filled from the options of the plugin. */
export const paginationStore = (editor: Editor): StateStore<PaginationState> =>
  // By its key, so that the React plugin does not load this one.
  getPluginStore(
    editor,
    'pagination'
  ) as unknown as StateStore<PaginationState>;

/** Returns whether pagination layout is currently enabled on `editor`. */
export const paginationIsEnabled = (editor: Editor): boolean =>
  paginationStore(editor).get('enabled');

/** Enables or disables pagination layout on `editor`. */
export const paginationSetEnabled = (
  editor: Editor,
  enabled: boolean
): void => {
  paginationStore(editor).set('enabled', enabled);
};

/** Toggles pagination layout on `editor` and returns the new enabled state. */
export const paginationToggle = (editor: Editor): boolean => {
  const next = !paginationIsEnabled(editor);
  paginationSetEnabled(editor, next);
  return next;
};

/** Reads the active document page settings from `editor`. */
export const paginationGetPage = (editor: Editor): PageSettings =>
  readStoredPageSettings(editor) ??
  (hasPlugin(editor, 'pagination')
    ? paginationStore(editor).get('page')
    : DEFAULT_PAGE_SETTINGS);

/** Validates and stores document page settings on `editor`. */
export function paginationSetPage(editor: Editor, page: PageSettings): void {
  if (editor.readOnly) return;
  const value = pageSettingsCodec.decode(page);
  editor.update((tx) => {
    recordSet(tx, 'shared-state', PAGE_SETTINGS_FIELD_KEY, { value });
  });
}

/** Sets the vertical gap (in px) between rendered pages on `editor`. */
export const paginationSetPageGap = (editor: Editor, pageGap: number): void => {
  paginationStore(editor).set('pageGap', pageGap);
};

/** The store of the plugin, and the record that holds the page settings of a document. */
export const paginationFacets = () =>
  [
    provide(schemaFacet, ({ records }) => {
      records.push({ names: ['shared-state'] });
    }),
    provide(pluginStoreFacet, {
      initialState: INITIAL_STATE,
      key: 'pagination',
    }),
  ] as const;

/** Base editor plugin registering pagination state and document page settings. */
export const PaginationBasePlugin =
  /*#__PURE__*/
  definePlugin({
    build: paginationFacets,
    key: 'pagination',
  });
