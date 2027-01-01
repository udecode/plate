import {
  decorationFacet,
  type DOMPart,
  definePlugin,
  type Editor,
  type EditorState,
  type ElementNode,
  getPluginStore,
  getPluginViewStore,
  isTextblock,
  keymap,
  pluginStoreFacet,
  provide,
  type StateStore,
  textsIn,
  type ViewId,
  type ViewScope,
} from '../../core';

/** Non-printing formatting mark categories rendered by `NonPrintingPlugin`. */
export type NonPrintingMarkKind =
  | 'column-break'
  | 'nbsp'
  | 'page-break'
  | 'paragraph'
  | 'section-break'
  | 'soft-break'
  | 'space'
  | 'tab';

/** Display glyphs and break labels used by `NonPrintingPlugin`. */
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

/** Editor-scoped configuration for `NonPrintingPlugin`. */
export type NonPrintingState = Readonly<{
  defaultEnabled: boolean;
  enabled: boolean;
  symbols: Partial<NonPrintingSymbols>;
}>;

/** View-scoped visibility override for `NonPrintingPlugin`. */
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

const SECTION_BREAK_LABELS: Readonly<Record<string, string>> = Object.freeze({
  continuous: 'continuous',
  evenPage: 'even page',
  nextPage: 'next page',
  oddPage: 'odd page',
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

/** Returns the non-printing break kind and display label for a break element. */
export function getNonPrintingBreakElementKind(
  element: ElementNode,
  symbols: NonPrintingSymbols
): Readonly<{
  kind: 'column-break' | 'page-break' | 'section-break';
  label: string;
}> | null {
  switch (element.type) {
    case 'pageBreak':
    case 'page_break': {
      return { kind: 'page-break', label: symbols.pageBreak };
    }
    case 'columnBreak':
    case 'column_break': {
      return { kind: 'column-break', label: symbols.columnBreak };
    }
    case 'sectionBreak':
    case 'section_break': {
      const rawBreakType = element.breakType;
      const suffix =
        typeof rawBreakType === 'string'
          ? SECTION_BREAK_LABELS[rawBreakType]
          : undefined;
      return {
        kind: 'section-break',
        label: suffix
          ? `${symbols.sectionBreak} (${suffix})`
          : symbols.sectionBreak,
      };
    }
    default: {
      return null;
    }
  }
}

const SPACES: Readonly<
  Record<string, readonly [NonPrintingMarkKind, keyof NonPrintingSymbols]>
> = {
  ' ': ['space', 'space'],
  '\u00A0': ['nbsp', 'nbsp'],
  '\t': ['tab', 'tab'],
  '\n': ['soft-break', 'softBreak'],
};
/** What shows the spaces, breaks and the end of one block. */
export function* nonPrintingParts(
  state: EditorState,
  node: ElementNode,
  symbols: NonPrintingSymbols
): Generator<DOMPart> {
  for (const [at, { text }] of textsIn(state, node)) {
    for (const { 0: space, index } of text.matchAll(/[ \u00A0\t\n]/g)) {
      const [kind, symbol] = SPACES[space];
      const from = at + index;
      const attrs = {
        'data-non-printing': kind,
        'data-non-printing-glyph': symbols[symbol],
      };
      const spec = { tag: 'span', attrs };
      yield { kind: 'mark', from, to: from + 1, spec };
    }
  }
  const label = (kind: NonPrintingMarkKind, text: string): DOMPart => ({
    kind: 'node',
    attrs: { 'data-non-printing': kind, 'data-non-printing-label': text },
  });
  const pageBreak = getNonPrintingBreakElementKind(node, symbols);
  if (pageBreak) {
    yield label(pageBreak.kind, pageBreak.label);
    return;
  }
  if (node.pageBreakBefore === true) {
    yield label('page-break', symbols.pageBreak);
  }
  if (!state.schema.nodes[node.type]?.void && isTextblock(state, node.type)) {
    const attrs = {
      'data-non-printing': 'paragraph',
      'data-non-printing-glyph': symbols.paragraph,
    };
    yield { kind: 'node', attrs };
  }
}

/** Configuration options for the non-printing characters plugin. */
export interface NonPrintingPluginOptions {
  readonly component?: unknown;
  readonly defaultEnabled?: boolean;
  readonly initialState?: Partial<NonPrintingState>;
  readonly symbols?: Partial<NonPrintingSymbols>;
  readonly [key: string]: unknown;
}

const defaultNonPrintingOptions: NonPrintingPluginOptions = {
  defaultEnabled: undefined,
  symbols: undefined,
};

const resolveInitialNonPrintingState = (
  options: NonPrintingPluginOptions
): NonPrintingState => {
  const rawInitial = options.initialState;
  const initial =
    rawInitial && typeof rawInitial === 'object' ? rawInitial : undefined;
  return {
    defaultEnabled:
      typeof initial?.defaultEnabled === 'boolean'
        ? initial.defaultEnabled
        : typeof options.defaultEnabled === 'boolean'
          ? options.defaultEnabled
          : false,
    enabled: typeof initial?.enabled === 'boolean' ? initial.enabled : false,
    symbols:
      initial?.symbols ??
      (options.symbols && typeof options.symbols === 'object'
        ? options.symbols
        : {}),
  };
};

/** Returns the session-scoped state store backing `NonPrintingPlugin` on `editor`. */
export function getNonPrintingSessionStore(
  editor: Editor
): StateStore<NonPrintingState> {
  return getPluginStore(
    editor,
    'non_printing'
  ) as unknown as StateStore<NonPrintingState>;
}

/** Returns the view-scoped state store backing `NonPrintingPlugin` on `view`. */
export function getNonPrintingViewStore(
  view: Editor | ViewScope
): StateStore<NonPrintingViewState> {
  return getPluginViewStore(
    view,
    'non_printing'
  ) as unknown as StateStore<NonPrintingViewState>;
}

/** Returns whether non-printing character decorations are currently enabled on `view`. */
export function nonPrintingIsEnabled(view: Editor | ViewScope): boolean {
  const editor = 'editor' in view ? view.editor : view;
  const viewEnabled = getNonPrintingViewStore(view).get('enabled');
  return Boolean(
    viewEnabled ?? getNonPrintingSessionStore(editor).get('defaultEnabled')
  );
}

/** Sets non-printing character visibility for the current view. */
export function nonPrintingSetEnabled(
  view: Editor | ViewScope,
  enabled: boolean
): boolean {
  getNonPrintingViewStore(view).set({ enabled });
  return enabled;
}

/** Toggles non-printing character visibility for the current view. */
export function nonPrintingToggle(view: Editor | ViewScope): boolean {
  return nonPrintingSetEnabled(view, !nonPrintingIsEnabled(view));
}

/** What each view shows. A view that is not in here shows nothing. */
const shownIn =
  /*#__PURE__*/
  new WeakMap<
    ViewId,
    Readonly<{ editor: Editor; symbols: NonPrintingSymbols }>
  >();
/** Headless plugin toggling visible non-printing whitespace and break marks. */
export const NonPrintingPlugin = definePlugin<NonPrintingPluginOptions>({
  build: ({ options }) => [
    provide(pluginStoreFacet, {
      initialState: () => resolveInitialNonPrintingState(options),
      initialViewState: () => ({ enabled: null }),
      key: 'non_printing',
    }),
    provide(decorationFacet, {
      pluginKey: 'non_printing',
      block(node, { id }) {
        const { editor, symbols } = shownIn.get(id) ?? {};
        return editor && symbols
          ? nonPrintingParts(editor.state, node, symbols)
          : [];
      },
      observe({ editor, id, refresh, scope }) {
        const read = () => {
          const { symbols } = getNonPrintingSessionStore(editor).get();
          if (nonPrintingIsEnabled(scope) || nonPrintingIsEnabled(editor)) {
            shownIn.set(id, {
              editor,
              symbols: resolveNonPrintingSymbols(symbols),
            });
          } else shownIn.delete(id);
        };
        const reread = () => {
          read();
          refresh(null);
        };
        read();
        const stops = [
          getNonPrintingViewStore(editor),
          getNonPrintingViewStore(scope),
          getNonPrintingSessionStore(editor),
        ].map((store) => store.subscribe(reread));
        return () => {
          for (const stop of stops) stop();
        };
      },
    }),
    keymap('non_printing', {
      toggle: {
        handler: ({ editor }): boolean => nonPrintingToggle(editor),
        keys: ['mod+shift+p', 'mod+shift+8'],
        readOnly: true,
      },
    }),
  ],
  key: 'non_printing',
  options: defaultNonPrintingOptions,
});
