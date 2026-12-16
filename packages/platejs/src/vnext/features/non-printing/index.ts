import { definePlugin } from '../../core';

/** Non-printing formatting mark categories rendered by `BaseNonPrintingPlugin`. */
export type NonPrintingMarkKind =
  | 'column-break'
  | 'nbsp'
  | 'page-break'
  | 'paragraph'
  | 'section-break'
  | 'soft-break'
  | 'space'
  | 'tab';

/** Display glyphs and break labels used by `BaseNonPrintingPlugin`. */
export type NonPrintingSymbols = Readonly<{
  columnBreak: string;
  nbsp: string;
  pageBreak: string;
  paragraph: string;
  sectionBreak: string;
  softBreak: string;
  space: string;
  tab: string;
}>;

/** Editor-scoped configuration for `BaseNonPrintingPlugin`. */
export type NonPrintingState = Readonly<{
  defaultEnabled: boolean;
  enabled: boolean;
  symbols: Partial<NonPrintingSymbols>;
}>;

/** View-scoped visibility override for `BaseNonPrintingPlugin`. */
export type NonPrintingViewState = Readonly<{
  enabled: boolean | null;
}>;

/** Default formatting glyphs and break labels matching Google Docs and Word conventions. */
export const DEFAULT_NON_PRINTING_SYMBOLS: NonPrintingSymbols = Object.freeze({
  columnBreak: 'Column break',
  nbsp: '°',
  pageBreak: 'Page break',
  paragraph: '¶',
  sectionBreak: 'Section break',
  softBreak: '↵',
  space: '·',
  tab: '→',
});

/** Merge user symbol overrides with `DEFAULT_NON_PRINTING_SYMBOLS`. */
export function resolveNonPrintingSymbols(
  overrides: Partial<NonPrintingSymbols> | undefined
): NonPrintingSymbols {
  if (!overrides) return DEFAULT_NON_PRINTING_SYMBOLS;
  return {
    columnBreak:
      overrides.columnBreak ?? DEFAULT_NON_PRINTING_SYMBOLS.columnBreak,
    nbsp: overrides.nbsp ?? DEFAULT_NON_PRINTING_SYMBOLS.nbsp,
    pageBreak: overrides.pageBreak ?? DEFAULT_NON_PRINTING_SYMBOLS.pageBreak,
    paragraph: overrides.paragraph ?? DEFAULT_NON_PRINTING_SYMBOLS.paragraph,
    sectionBreak:
      overrides.sectionBreak ?? DEFAULT_NON_PRINTING_SYMBOLS.sectionBreak,
    softBreak: overrides.softBreak ?? DEFAULT_NON_PRINTING_SYMBOLS.softBreak,
    space: overrides.space ?? DEFAULT_NON_PRINTING_SYMBOLS.space,
    tab: overrides.tab ?? DEFAULT_NON_PRINTING_SYMBOLS.tab,
  };
}

export interface BaseNonPrintingPluginOptions {
  readonly component?: unknown;
  readonly defaultEnabled?: boolean;
  readonly symbols?: Partial<NonPrintingSymbols>;
  readonly [key: string]: unknown;
}

const defaultNonPrintingOptions: BaseNonPrintingPluginOptions = {};

export const BaseNonPrintingPlugin = definePlugin({
  api: ({ state }) => ({
    isEnabled: (): boolean => Boolean(state.get('enabled')),
    setEnabled: (enabled: boolean): boolean => {
      state.set('enabled', enabled);
      return enabled;
    },
    toggle: (): boolean => {
      const next = !state.get('enabled');
      state.set('enabled', next);
      return next;
    },
  }),
  commands: ({ state }) => ({
    setEnabled: (enabled: boolean): boolean => {
      state.set('enabled', enabled);
      return enabled;
    },
    toggle: (): boolean => {
      const next = !state.get('enabled');
      state.set('enabled', next);
      return next;
    },
  }),
  key: 'non_printing',
  options: defaultNonPrintingOptions,
  stateFields: (): NonPrintingState => ({
    defaultEnabled: false,
    enabled: false,
    symbols: {},
  }),
});
