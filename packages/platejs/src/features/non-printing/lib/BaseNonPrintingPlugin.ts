import {
  definePlugin,
  type Descendant,
  ElementApi,
  TextApi,
  type Decoration,
  type Element,
  type MarkDecoration,
  type NodeEntry,
  type Text,
} from '../../../core';
import {
  type DecorationRefresh,
  getViewPresentation,
  onPresentationRelease,
  type ViewPresentation,
} from '../../../facade';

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
  /** Whether newly mounted views start with non-printing characters visible. */
  defaultEnabled: boolean;
  /** Optional overrides for displayed glyphs and break labels. */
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

const EMPTY_DECORATIONS: readonly never[] = Object.freeze([]);

const SECTION_BREAK_LABELS: Readonly<Record<string, string>> = Object.freeze({
  continuous: 'continuous',
  evenPage: 'even page',
  nextPage: 'next page',
  oddPage: 'odd page',
});

/** Merge user symbol overrides with `DEFAULT_NON_PRINTING_SYMBOLS`. */
export const resolveNonPrintingSymbols = (
  overrides: Partial<NonPrintingSymbols> | undefined
): NonPrintingSymbols => {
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
};

type NonPrintingReadView = Readonly<{
  key: (node: Element | Text) => string;
  read: Readonly<{
    schema: Readonly<{
      isBlock: (node: Element) => boolean;
      isVoid: (node: Element) => boolean;
    }>;
  }>;
}>;

const getBreakElementKind = (
  element: Element,
  symbols: NonPrintingSymbols
): Readonly<{
  kind: 'column-break' | 'page-break' | 'section-break';
  label: string;
}> | null => {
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
      const rawBreakType = (element as Readonly<Record<string, unknown>>)
        .breakType;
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
};

const hasPageBreakBefore = (element: Element): boolean =>
  (element as Readonly<Record<string, unknown>>).pageBreakBefore === true;

/** Collect inline whitespace and soft-break mark decorations for one text entry. */
export const collectNonPrintingTextDecorations = (
  view: NonPrintingReadView,
  [node, path]: NodeEntry,
  symbols: NonPrintingSymbols
): readonly MarkDecoration[] => {
  if (!TextApi.isText(node) || node.text.length === 0) {
    return EMPTY_DECORATIONS;
  }

  const { text } = node;
  let decorations: MarkDecoration[] | null = null;
  let nodeKey = '';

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

    if (!decorations) {
      decorations = [];
      nodeKey = view.key(node);
    }

    decorations.push({
      attributes: {
        'data-non-printing': kind,
        'data-non-printing-glyph': glyph,
      },
      key: `non-printing:${kind}:${nodeKey}:${index}`,
      range: {
        anchor: { offset: index, path },
        focus: { offset: index + 1, path },
      },
    });
  }

  return decorations ?? EMPTY_DECORATIONS;
};

/**
 * Collect block-level break and paragraph-ending decorations for one entry.
 * When `renderWidget` is provided (React), emits zero-shift inline/block widget
 * decorations; in headless mode, emits node decorations for breaks and leaf blocks.
 */
export const collectNonPrintingEntryDecorations = <TWidget = never>(
  view: NonPrintingReadView,
  entry: NodeEntry,
  symbols: NonPrintingSymbols,
  renderWidget?: () => TWidget
): ReadonlyArray<Decoration<TWidget>> => {
  const [node, path] = entry;

  if (TextApi.isText(node)) {
    return collectNonPrintingTextDecorations(view, entry, symbols);
  }

  if (!ElementApi.isElement(node) || !view.read.schema.isBlock(node)) {
    return EMPTY_DECORATIONS;
  }

  const decorations: Array<Decoration<TWidget>> = [];
  const nodeKey = view.key(node);
  const breakElement = getBreakElementKind(node, symbols);

  if (breakElement) {
    if (renderWidget) {
      decorations.push({
        as: 'div',
        at: path,
        attributes: {
          'aria-hidden': 'true',
          'data-non-printing': breakElement.kind,
          'data-non-printing-label': breakElement.label,
        },
        block: true,
        key: `non-printing:${breakElement.kind}:${nodeKey}`,
        kind: 'widget',
        render: renderWidget,
        side: -1,
      });
    } else {
      decorations.push({
        at: path,
        attributes: {
          'data-non-printing': breakElement.kind,
          'data-non-printing-label': breakElement.label,
        },
        key: `non-printing:${breakElement.kind}:${nodeKey}`,
        kind: 'node',
      });
    }
  }

  if (hasPageBreakBefore(node) && breakElement?.kind !== 'page-break') {
    if (renderWidget) {
      decorations.push({
        as: 'div',
        at: path,
        attributes: {
          'aria-hidden': 'true',
          'data-non-printing': 'page-break',
          'data-non-printing-label': symbols.pageBreak,
        },
        block: true,
        key: `non-printing:page-break-before:${nodeKey}`,
        kind: 'widget',
        render: renderWidget,
        side: -1,
      });
    } else {
      decorations.push({
        at: path,
        attributes: {
          'data-non-printing': 'page-break',
          'data-non-printing-label': symbols.pageBreak,
        },
        key: `non-printing:page-break-before:${nodeKey}`,
        kind: 'node',
      });
    }
  }

  if (
    view.read.schema.isVoid(node) ||
    breakElement ||
    node.children.length === 0
  ) {
    return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
  }

  for (const child of node.children) {
    if (ElementApi.isElement(child) && view.read.schema.isBlock(child)) {
      return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
    }
  }

  let current: Descendant = node;
  const textPath = [...path];

  while (ElementApi.isElement(current)) {
    if (current !== node && view.read.schema.isVoid(current)) {
      return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
    }

    const children: readonly Descendant[] = current.children;
    const lastIndex = children.length - 1;

    if (lastIndex < 0) {
      return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
    }

    textPath.push(lastIndex);
    current = children[lastIndex];
  }

  if (renderWidget) {
    const isOnlyEmptyChild =
      node.children.length === 1 && current.text.length === 0;

    decorations.push({
      at: { offset: current.text.length, path: textPath },
      attributes: {
        'aria-hidden': 'true',
        'data-non-printing': 'paragraph',
        'data-non-printing-glyph': symbols.paragraph,
      },
      key: `non-printing:paragraph:${nodeKey}`,
      kind: 'widget',
      render: renderWidget,
      // Place before the line-break sentinel in empty blocks so the pilcrow stays on line 1.
      side: isOnlyEmptyChild ? -1 : 1,
    });
  } else {
    decorations.push({
      at: path,
      attributes: {
        'data-non-printing': 'paragraph',
        'data-non-printing-glyph': symbols.paragraph,
      },
      key: `non-printing:paragraph:${nodeKey}`,
      kind: 'node',
    });
  }

  return decorations;
};

/**
 * View-only non-printing characters overlay built over editor decorations.
 * Renders markers for spaces, non-breaking spaces, tabs, soft line breaks,
 * paragraph endings, and manual page/column/section breaks without mutating
 * document content, selection, clipboard output, or undo history.
 */
export const BaseNonPrintingPlugin = definePlugin('nonPrinting', {
  initialState: (): NonPrintingState => ({
    defaultEnabled: false,
    symbols: {},
  }),
  initialViewState: (): NonPrintingViewState => ({
    enabled: null,
  }),
})
  .extend(({ store, viewStoreOf }) => {
    let cachedOverride: Partial<NonPrintingSymbols> | undefined;
    let cachedSymbols: NonPrintingSymbols = DEFAULT_NON_PRINTING_SYMBOLS;

    const refreshers = new WeakMap<
      ViewPresentation,
      Set<(input: DecorationRefresh) => void>
    >();
    const observedPresentations = new WeakSet<ViewPresentation>();

    const getSymbols = (): NonPrintingSymbols => {
      const override = store.get('symbols');

      if (override !== cachedOverride) {
        cachedOverride = override;
        cachedSymbols = resolveNonPrintingSymbols(override);
      }

      return cachedSymbols;
    };

    const refreshPresentation = (presentation: ViewPresentation) => {
      const set = refreshers.get(presentation);

      if (!set) return;
      for (const refresh of set) {
        refresh({ nodeKeys: 'all' });
      }
    };

    const resolveEnabled = (
      viewStore: Readonly<{ get: (key: 'enabled') => boolean | null }>
    ): boolean => viewStore.get('enabled') ?? store.get('defaultEnabled');

    return {
      api: ({ editor: view, viewStore }) => {
        const presentation = getViewPresentation(view);

        if (!observedPresentations.has(presentation)) {
          observedPresentations.add(presentation);
          let previous = resolveEnabled(viewStore);
          const unsubscribe = viewStore.subscribe(() => {
            const next = resolveEnabled(viewStore);

            if (next === previous) return;
            previous = next;
            refreshPresentation(presentation);
          });

          onPresentationRelease(presentation, () => {
            observedPresentations.delete(presentation);
            refreshers.delete(presentation);
            unsubscribe();
          });
        }

        return {
          /** Return whether non-printing characters are visible in this view. */
          isEnabled: (): boolean => resolveEnabled(viewStore),
          /** Show or hide non-printing characters in this view without mutating the document. */
          setEnabled: (enabled: boolean): boolean => {
            if (resolveEnabled(viewStore) !== enabled) {
              viewStore.set({ enabled });
            }

            return enabled;
          },
          /** Toggle non-printing characters visibility in this view. */
          toggle: (): boolean => {
            const next = !resolveEnabled(viewStore);

            viewStore.set({ enabled: next });

            return next;
          },
        };
      },
      decorate: {
        static: false,
        observe: ({ editor: view, refresh }) => {
          const presentation = getViewPresentation(view);
          let set = refreshers.get(presentation);

          if (!set) {
            set = new Set();
            refreshers.set(presentation, set);
          }
          set.add(refresh);

          let previousEnabled =
            view.read((state) => viewStoreOf(state).get('enabled')) ??
            store.get('defaultEnabled');
          let previousSymbols = store.get('symbols');

          const unsubscribeStore = store.subscribe(() => {
            const nextEnabled =
              view.read((state) => viewStoreOf(state).get('enabled')) ??
              store.get('defaultEnabled');
            const nextSymbols = store.get('symbols');
            const enabledChanged = nextEnabled !== previousEnabled;
            const symbolsChanged = nextSymbols !== previousSymbols;

            previousEnabled = nextEnabled;
            previousSymbols = nextSymbols;

            if (enabledChanged || (symbolsChanged && nextEnabled)) {
              refresh({ nodeKeys: 'all' });
            }
          });

          return () => {
            unsubscribeStore();
            const current = refreshers.get(presentation);

            if (!current) return;
            current.delete(refresh);
            if (current.size === 0) refreshers.delete(presentation);
          };
        },
        read: ({ editor: view, entry }) => {
          const enabled =
            view.read((state) => viewStoreOf(state).get('enabled')) ??
            store.get('defaultEnabled');

          if (!enabled) {
            return EMPTY_DECORATIONS;
          }

          return collectNonPrintingEntryDecorations(view, entry, getSymbols());
        },
      },
    };
  })
  .extend({
    shortcuts: {
      toggle: { keys: 'mod+shift+p', readOnly: true },
    },
  });
