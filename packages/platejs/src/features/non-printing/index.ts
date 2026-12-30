import {
  decorationFacet,
  type DecorationEntry,
  definePlugin,
  type Editor,
  type EditorState,
  type ElementNode,
  getPluginStore,
  getPluginViewStore,
  isElementNode,
  isInline,
  isTextblock,
  keymap,
  pluginStoreFacet,
  provide,
  span,
  type Span,
  type StateStore,
  type ViewScope,
} from '../../core';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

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

/** Collects non-printing whitespace, break, and paragraph-ending decorations over `visible` spans. */
export function collectNonPrintingDecorations(
  state: EditorState,
  visible: readonly Span[],
  symbols: NonPrintingSymbols,
  options?: Readonly<{ marksOnly?: boolean }>
): readonly Decoration[] {
  const ranges =
    visible.length > 0 ? visible : [span(0, state.doc.size(), undefined)];
  const decorations: Decoration[] = [];
  const seenNodes = new Set<string>();

  for (const range of ranges) {
    for (const [key, at, node] of state.doc.nodes(range)) {
      if (!isElementNode(node)) {
        const { text } = node;
        for (let index = 0; index < text.length; index += 1) {
          const code = text.charCodeAt(index);
          let kind: 'nbsp' | 'soft-break' | 'space' | 'tab' | null = null;
          let glyph = '';
          if (code === 0x20) {
            kind = 'space';
            glyph = symbols.space;
          } else if (code === 0xa0) {
            kind = 'nbsp';
            glyph = symbols.nbsp;
          } else if (code === 0x09) {
            kind = 'tab';
            glyph = symbols.tab;
          } else if (code === 0x0a) {
            kind = 'soft-break';
            glyph = symbols.softBreak;
          } else {
            continue;
          }
          decorations.push({
            kind: 'mark',
            range: span(at.pos + index, at.pos + index + 1, at.root),
            spec: {
              attrs: {
                'data-non-printing': kind,
                'data-non-printing-glyph': glyph,
              },
              tag: 'span',
            },
          });
        }
        continue;
      }

      if (options?.marksOnly || seenNodes.has(key) || isInline(state, node)) {
        continue;
      }
      seenNodes.add(key);

      const breakElement = getNonPrintingBreakElementKind(node, symbols);
      if (breakElement) {
        decorations.push({
          attrs: {
            'data-non-printing': breakElement.kind,
            'data-non-printing-label': breakElement.label,
          },
          kind: 'node',
          node: key,
        });
        continue;
      }

      if (node.pageBreakBefore === true) {
        decorations.push({
          attrs: {
            'data-non-printing': 'page-break',
            'data-non-printing-label': symbols.pageBreak,
          },
          kind: 'node',
          node: key,
        });
      }

      if (
        !state.schema.nodes[node.type]?.void &&
        isTextblock(state, node.type)
      ) {
        decorations.push({
          attrs: {
            'data-non-printing': 'paragraph',
            'data-non-printing-glyph': symbols.paragraph,
          },
          kind: 'node',
          node: key,
        });
      }
    }
  }

  return decorations;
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

/** Headless plugin toggling visible non-printing whitespace and break marks. */
export const NonPrintingPlugin = definePlugin<NonPrintingPluginOptions>({
  build: ({ options }) => [
    provide(pluginStoreFacet, {
      initialState: () => resolveInitialNonPrintingState(options),
      initialViewState: () => ({ enabled: null }),
      key: 'non_printing',
    }),
    provide(decorationFacet, {
      decorate: ({ editor, scope, state, visible }) => {
        if (!nonPrintingIsEnabled(scope) && !nonPrintingIsEnabled(editor)) {
          return [];
        }
        const symbols = resolveNonPrintingSymbols(
          getNonPrintingSessionStore(editor).get('symbols')
        );
        return collectNonPrintingDecorations(state, visible, symbols);
      },
      observe: ({ editor, refresh }) => {
        const stopView = getNonPrintingViewStore(editor).subscribe(refresh);
        const stopSymbols =
          getNonPrintingSessionStore(editor).subscribe(refresh);
        return () => {
          stopView();
          stopSymbols();
        };
      },
      pluginKey: 'non_printing',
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
