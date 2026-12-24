import {
  definePlugin,
  type Descendant,
  type Editor,
  getPlainText,
  fieldGet,
  metaGet,
  valueGet,
} from '../core';
import {
  DEFAULT_PAGE_SETTINGS,
  PAGE_SETTINGS_FIELD_KEY,
  type PageSettings,
  pageSettingsCodec,
  paginationPageField,
  tryDecodePageSettings,
} from './page-settings';

export * from './page-settings';

/** Height and typography estimation parameters for paginating blocks into page slices. */
export interface PageBoxConfig {
  readonly charsPerLine?: number;
  readonly lineHeightPx?: number;
  readonly pageHeightPx: number;
}

/** Contiguous range of top-level blocks assigned to a single estimated page. */
export interface PageSlice {
  readonly endBlock: number;
  readonly estimatedHeightPx: number;
  readonly pageIndex: number;
  readonly startBlock: number;
}

/** Groups top-level blocks into estimated page slices using line height heuristics. */
export function paginateBlocks(
  blocks: readonly Descendant[],
  config: PageBoxConfig
): PageSlice[] {
  const charsPerLine = Math.max(
    1,
    Number.isFinite(config.charsPerLine) ? (config.charsPerLine as number) : 80
  );
  const lineHeightPx = Math.max(
    1,
    Number.isFinite(config.lineHeightPx) ? (config.lineHeightPx as number) : 24
  );
  const rawPageHeight = Number.isFinite(config.pageHeightPx)
    ? config.pageHeightPx
    : lineHeightPx;
  const pageHeight = Math.max(lineHeightPx, rawPageHeight);
  const pages: PageSlice[] = [];
  let start = 0;
  let acc = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const text = getPlainText([blocks[i]]);
    const lines = Math.max(1, Math.ceil(text.length / charsPerLine));
    const h = lines * lineHeightPx + 8;
    if (acc > 0 && acc + h > pageHeight) {
      pages.push({
        endBlock: i,
        estimatedHeightPx: acc,
        pageIndex: pages.length,
        startBlock: start,
      });
      start = i;
      acc = h;
    } else {
      acc += h;
    }
  }
  if (blocks.length > 0) {
    pages.push({
      endBlock: blocks.length,
      estimatedHeightPx: acc,
      pageIndex: pages.length,
      startBlock: start,
    });
  }
  return pages;
}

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

/** Reads the active document page settings from `editor`. */
export function paginationGetPage(editor: Editor): PageSettings {
  const fromField = fieldGet(editor, paginationPageField);
  if (fromField) return fromField;
  const fromRecord = readStoredPageSettings(valueGet(editor).records);
  if (fromRecord) return fromRecord;
  const fromMeta = tryDecodePageSettings(
    metaGet(editor)[PAGE_SETTINGS_FIELD_KEY]
  );
  return fromMeta ?? DEFAULT_PAGE_SETTINGS;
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
}

/** Base editor plugin storing and updating document page layout settings. */
export const BasePaginationPlugin = definePlugin({
  api: ({ editor }) => ({
    getPage: (): PageSettings => paginationGetPage(editor),
    setPage: (page: PageSettings) => {
      paginationSetPage(editor, page);
    },
  }),
  key: 'pagination',
});
