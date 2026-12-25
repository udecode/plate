import { parseAsBoolean, parseAsStringLiteral, type Values } from 'nuqs';
import { definePlugin, defineStateField } from 'platejs';
import { pageSettingsCodec, type PageSettings } from 'platejs/pagination';

import type { CustomElementType } from '../custom-types.d';
import { parseAsBoundedInteger } from '../query-controls';

export type PaginationBlockFormat = Extract<
  CustomElementType,
  'heading-one' | 'heading-three' | 'heading-two' | 'paragraph'
>;

const pagePresetOptions = ['a4', 'letter'] as const;

export const PAGE_GAP = 24;
export const PAGE_STACK_SAFE_INLINE = 72;
export const PAGE_CODE_FONT = 'SFMono-Regular, Menlo, monospace';
const DEFAULT_MEDIA_HEIGHT = 240;
const DEFAULT_TABLE_ROW_HEIGHT = 36;
const DEFAULT_TABLE_ROWS = 40;
const DEFAULT_STRESS_PAGES = 0;
export const MAX_MEDIA_HEIGHT = 1200;
export const MAX_TABLE_ROW_HEIGHT = 960;
export const MAX_TABLE_ROWS = 1000;
export const MAX_STRESS_PAGES = 2000;

export const paginationControlParsers = {
  debugFrames: parseAsBoolean.withDefault(false),
  longBlockPages: parseAsBoundedInteger(0, 40).withDefault(0),
  margins: parseAsBoundedInteger(48, 240).withDefault(96),
  mediaHeight: parseAsBoundedInteger(120, MAX_MEDIA_HEIGHT).withDefault(
    DEFAULT_MEDIA_HEIGHT
  ),
  paged: parseAsBoolean.withDefault(true),
  preset: parseAsStringLiteral(pagePresetOptions).withDefault('a4'),
  stressPages: parseAsBoundedInteger(0, MAX_STRESS_PAGES).withDefault(
    DEFAULT_STRESS_PAGES
  ),
  tableRowHeight: parseAsBoundedInteger(28, MAX_TABLE_ROW_HEIGHT).withDefault(
    DEFAULT_TABLE_ROW_HEIGHT
  ),
  tableRows: parseAsBoundedInteger(8, MAX_TABLE_ROWS).withDefault(
    DEFAULT_TABLE_ROWS
  ),
};

export const paginationControlUrlKeys = {
  debugFrames: 'debug',
  longBlockPages: 'long_block_pages',
  mediaHeight: 'media_height',
  stressPages: 'stress_pages',
  tableRowHeight: 'row_height',
  tableRows: 'rows',
};

export type PaginationControls = Values<typeof paginationControlParsers>;

type PaginationControlsUpdate =
  | Partial<PaginationControls>
  | ((state: PaginationControls) => Partial<PaginationControls>);

export type SetPaginationControls = (update: PaginationControlsUpdate) => void;

export const createPageSettingsField = (initial: PageSettings) => {
  const field = defineStateField<PageSettings>({
    collab: 'shared',
    history: 'push',
    initial: () => initial,
    key: 'layout.page',
    persist: { ...pageSettingsCodec, version: 1 },
  });

  return {
    pageSettings: field,
    pageSettingsPlugin: definePlugin({
      key: 'pageSettings',
      build() {
        return [];
      },
    }),
  };
};
