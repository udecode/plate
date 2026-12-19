import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Range,
} from '../../core';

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

const EMPTY_DECORATIONS: readonly never[] = Object.freeze([]);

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
}

/** Decoration descriptor representing a visible non-printing formatting mark. */
export interface NonPrintingDecoration {
  readonly as?: string;
  readonly at?: unknown;
  readonly attributes: Readonly<Record<string, string | undefined>>;
  readonly block?: boolean;
  readonly key: string;
  readonly kind?: 'node' | 'widget';
  readonly range?: Range;
  readonly render?: () => unknown;
  readonly side?: -1 | 1;
}

/** Collect inline whitespace and soft-break mark decorations for one text entry. */
export function collectNonPrintingTextDecorations(
  editor: Editor,
  entry: readonly [Descendant, Path],
  symbols: NonPrintingSymbols
): readonly NonPrintingDecoration[] {
  const [node, path] = entry;
  if (!isTextNode(node) || node.text.length === 0) {
    return EMPTY_DECORATIONS;
  }

  const { text } = node;
  let decorations: NonPrintingDecoration[] | null = null;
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
      nodeKey = String(editor.read.key(node) ?? path.join('.'));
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
}

/** Collect text, break, and paragraph-ending decorations for one entry. */
export function collectNonPrintingEntryDecorations(
  editor: Editor,
  entry: readonly [Descendant, Path],
  symbols: NonPrintingSymbols,
  renderWidget?: () => unknown
): readonly NonPrintingDecoration[] {
  const [node, path] = entry;

  if (isTextNode(node)) {
    return collectNonPrintingTextDecorations(editor, entry, symbols);
  }

  if (!isElementNode(node) || editor.kit.schema.isInline(node.type)) {
    return EMPTY_DECORATIONS;
  }

  const decorations: NonPrintingDecoration[] = [];
  const nodeKey = String(editor.read.key(node) ?? path.join('.'));
  const breakElement = getNonPrintingBreakElementKind(node, symbols);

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

  if (
    (node as Readonly<Record<string, unknown>>).pageBreakBefore === true &&
    breakElement?.kind !== 'page-break'
  ) {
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
    editor.kit.schema.isVoid(node.type) ||
    breakElement ||
    node.children.length === 0
  ) {
    return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
  }

  for (const child of node.children) {
    if (isElementNode(child) && !editor.kit.schema.isInline(child.type)) {
      return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
    }
  }

  let current: Descendant = node;
  const textPath = [...path];
  while (isElementNode(current)) {
    if (current !== node && editor.kit.schema.isVoid(current.type)) {
      return decorations.length > 0 ? decorations : EMPTY_DECORATIONS;
    }
    const children: readonly Descendant[] = current.children;
    const lastIndex: number = children.length - 1;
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
}

/** Configuration options for the non-printing characters plugin. */
export interface BaseNonPrintingPluginOptions {
  readonly component?: unknown;
  readonly defaultEnabled?: boolean;
  readonly symbols?: Partial<NonPrintingSymbols>;
  readonly [key: string]: unknown;
}

const defaultNonPrintingOptions: BaseNonPrintingPluginOptions = {};

/** Headless plugin toggling visible non-printing whitespace and break marks. */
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
  decorate: {
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: (opts?: unknown) => void;
    }) => {
      const plugin = editor.plugin({ key: 'non_printing' }) as unknown as {
        readonly installed?: boolean;
        readonly state?: { readonly subscribe: (fn: () => void) => () => void };
      };
      if (!plugin?.installed || !plugin.state) return () => {};
      return plugin.state.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      });
    },
    read: ({
      editor,
      entry,
    }: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
    }) => {
      const plugin = editor.plugin({ key: 'non_printing' }) as unknown as {
        readonly installed?: boolean;
        readonly state?: { readonly get: (k: string) => unknown };
      };
      if (!plugin?.installed || !plugin.state?.get('enabled')) {
        return EMPTY_DECORATIONS;
      }
      const symbols = resolveNonPrintingSymbols(
        plugin.state.get('symbols') as Partial<NonPrintingSymbols> | undefined
      );
      return collectNonPrintingEntryDecorations(editor, entry, symbols);
    },
    static: false,
  },
  initialState: (): NonPrintingState => ({
    defaultEnabled: false,
    enabled: false,
    symbols: {},
  }),
  key: 'non_printing',
  options: defaultNonPrintingOptions,
  shortcuts: {
    toggle: {
      handler: ({ editor }: { readonly editor: Editor }): boolean => {
        const plugin = editor.plugin({ key: 'non_printing' }) as unknown as {
          readonly api?: { readonly toggle?: () => boolean };
        };
        return Boolean(plugin?.api?.toggle?.());
      },
      keys: ['mod+shift+p', 'mod+shift+8'],
      readOnly: true,
    },
  },
  stateFields: (): NonPrintingState => ({
    defaultEnabled: false,
    enabled: false,
    symbols: {},
  }),
});
