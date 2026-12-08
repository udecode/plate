import {
  DEFAULT_PAGE_SETTINGS,
  definePageSettingsIndex,
  type DefinePageSettingsIndexOptions,
  PAGE_SETTINGS_FIELD_KEY,
  type PageColumnFill,
  type PageColumns,
  type PageLayoutColumn,
  type PageLayoutColumnSeparator,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageMargins,
  type PageNumbering,
  type PageNumberPosition,
  type PageOrientation,
  type PagePreset,
  type PageRect,
  type PageSectionBreak,
  type PageSectionBreakEntry,
  type PageSectionOverride,
  type PageSectionSettings,
  type PageSettings,
  type PageSettingsJson,
  type PageSettingsSource,
  type PageSizePx,
  type PageStoryRoots,
  pageSettingsCodec,
  paginationPageField,
} from 'plitejs/pagination';

import { definePlugin } from '../core';

export {
  DEFAULT_PAGE_SETTINGS,
  definePageSettingsIndex,
  type DefinePageSettingsIndexOptions,
  PAGE_SETTINGS_FIELD_KEY,
  type PageColumnFill,
  type PageColumns,
  type PageLayoutColumn,
  type PageLayoutColumnSeparator,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageMargins,
  type PageNumbering,
  type PageNumberPosition,
  type PageOrientation,
  type PagePreset,
  type PageRect,
  type PageSectionBreak,
  type PageSectionBreakEntry,
  type PageSectionOverride,
  type PageSectionSettings,
  type PageSettings,
  pageSettingsCodec,
  type PageSettingsJson,
  type PageSettingsSource,
  type PageSizePx,
  type PageStoryRoots,
  paginationPageField,
};

/** Headless pagination plugin registering the shared `layout.page` state field for Node/server and DOCX pipelines. */
export const BasePaginationPlugin = definePlugin('pagination', {
  initialState: {
    page: DEFAULT_PAGE_SETTINGS,
  },
  schema: ({ plugins }) => ({
    roots: {
      'footer:*': plugins.blockContent(),
      'header:*': plugins.blockContent(),
    },
  }),
  stateFields: [paginationPageField],
}).extend(({ store }) => ({
  api: ({ editor }) => ({
    /** Return the current effective `PageSettings` (persisted state field or configured default). */
    getPage: (): PageSettings =>
      editor.read.getField(paginationPageField) ?? store.get('page'),
    /** Update persisted document `PageSettings` (validated via `pageSettingsCodec`). */
    setPage: (page: PageSettings) => {
      const validated = pageSettingsCodec.decode(page);

      editor.update((tx) => {
        tx.setField(paginationPageField, validated);
      });
    },
  }),
}));
