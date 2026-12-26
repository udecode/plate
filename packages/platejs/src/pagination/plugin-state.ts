import {
  definePlugin,
  type Editor,
  fieldGet,
  getPluginStore,
  hasPlugin,
  metaGet,
  pluginOptions,
  pluginStoreFacet,
  provide,
  recordsGet,
  type StateStore,
} from '../core';
import { NOOP, type PaginationState } from './flow-types';
import {
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  PAGE_SETTINGS_FIELD_KEY,
  type PageSettings,
  pageSettingsCodec,
  paginationPageField,
  tryDecodePageSettings,
} from './page-settings';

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

const readStoredPageSettings = (
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): PageSettings | null => {
  if (!records) return null;
  for (const set of ['shared-state', 'v4.registers'] as const) {
    const bucket = records[set];
    if (!bucket || typeof bucket !== 'object') continue;
    const entry = bucket[PAGE_SETTINGS_FIELD_KEY];
    if (!entry || typeof entry !== 'object') continue;
    const raw = 'value' in entry ? entry.value : entry;
    const unwrapped =
      raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
    const decoded = tryDecodePageSettings(unwrapped);
    if (decoded) return decoded;
  }
  return null;
};

function getPaginationStore(editor: Editor): StateStore<PaginationState> {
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

/** Reads the active document page settings from `editor`. */
export function paginationGetPage(editor: Editor): PageSettings {
  const fromField = fieldGet(editor, paginationPageField);
  if (fromField) return fromField;
  const fromRecord = readStoredPageSettings(recordsGet(editor));
  if (fromRecord) return fromRecord;
  const fromMeta = tryDecodePageSettings(
    metaGet(editor)[PAGE_SETTINGS_FIELD_KEY]
  );
  if (fromMeta) return fromMeta;
  return hasPlugin(editor, 'pagination')
    ? getPaginationStore(editor).get('page')
    : DEFAULT_PAGE_SETTINGS;
}

/** Validates and stores document page settings on `editor`. */
export function paginationSetPage(editor: Editor, page: PageSettings): void {
  const validated = pageSettingsCodec.decode(page);
  const encoded = pageSettingsCodec.encode(validated);
  editor.update((tx) => {
    tx.setField(paginationPageField, validated);
    tx.setRecord('shared-state', PAGE_SETTINGS_FIELD_KEY, {
      value: encoded,
    });
  });
  if (hasPlugin(editor, 'pagination')) {
    getPaginationStore(editor).set('page', validated);
  }
}

/** Returns the configured vertical gap (in px) between rendered pages on `editor`. */
export function paginationGetPageGap(editor: Editor): number {
  return getPaginationStore(editor).get('pageGap');
}

/** Sets the vertical gap (in px) between rendered pages on `editor`. */
export function paginationSetPageGap(editor: Editor, pageGap: number): void {
  getPaginationStore(editor).set('pageGap', pageGap);
}

export function readPaginationPluginState(
  editor: Editor | null
): PaginationState {
  if (!editor || !hasPlugin(editor, 'pagination')) {
    return {
      enabled: true,
      page: DEFAULT_PAGE_SETTINGS,
      pageGap: DEFAULT_PAGE_GAP,
    };
  }
  return {
    enabled: paginationIsEnabled(editor),
    page: paginationGetPage(editor),
    pageGap: paginationGetPageGap(editor),
  };
}

export function subscribePaginationPluginStore(
  editor: Editor | null,
  listener: () => void
): () => void {
  if (!editor) return NOOP;
  const unsubStore = hasPlugin(editor, 'pagination')
    ? getPaginationStore(editor).subscribe(() => listener())
    : null;
  const unsubCommit = editor.subscribe((commit) => {
    if (commit.changed.hasAny('state', 'records', 'configuration')) {
      listener();
    }
  });
  return () => {
    unsubStore?.();
    unsubCommit();
  };
}

/** Base editor plugin registering pagination state and document page settings. */
export const PaginationBasePlugin =
  /*#__PURE__*/
  definePlugin({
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
