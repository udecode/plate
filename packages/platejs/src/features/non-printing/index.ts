import {
  createStateStore,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Range,
  type StateStore,
  nodeKey as plateNodeKey,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';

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
      nodeKey = String(plateNodeKey(editor, node) ?? path.join('.'));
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
  const nodeKey = String(plateNodeKey(editor, node) ?? path.join('.'));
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

const NON_PRINTING_SESSION_STORES =
  /*#__PURE__*/
  new WeakMap<object, StateStore<NonPrintingState>>();

const NON_PRINTING_VIEW_STORES =
  /*#__PURE__*/
  new WeakMap<Editor, StateStore<NonPrintingViewState>>();

const readInitialNonPrintingState = (editor: Editor): NonPrintingState => {
  const opts = editor.kit.pluginsByKey.get('non_printing')?.options;
  const rawInitial = opts?.initialState;
  const initial =
    rawInitial && typeof rawInitial === 'object'
      ? (rawInitial as Partial<NonPrintingState>)
      : undefined;
  return {
    defaultEnabled:
      typeof initial?.defaultEnabled === 'boolean'
        ? initial.defaultEnabled
        : typeof opts?.defaultEnabled === 'boolean'
          ? opts.defaultEnabled
          : false,
    enabled: typeof initial?.enabled === 'boolean' ? initial.enabled : false,
    symbols:
      initial?.symbols ??
      (opts?.symbols && typeof opts.symbols === 'object' ? opts.symbols : {}),
  };
};

/** Returns the session-scoped state store backing `BaseNonPrintingPlugin` on `editor`. */
export function getNonPrintingSessionStore(
  editor: Editor
): StateStore<NonPrintingState> {
  const session = getRawSession(editor);
  let store = NON_PRINTING_SESSION_STORES.get(session);
  if (!store) {
    store = createStateStore<NonPrintingState>(
      readInitialNonPrintingState(editor)
    );
    NON_PRINTING_SESSION_STORES.set(session, store);
  }
  return store;
}

/** Returns the view-scoped state store backing `BaseNonPrintingPlugin` on `editor`. */
export function getNonPrintingViewStore(
  editor: Editor
): StateStore<NonPrintingViewState> {
  let store = NON_PRINTING_VIEW_STORES.get(editor);
  if (!store) {
    store = createStateStore<NonPrintingViewState>({ enabled: null });
    NON_PRINTING_VIEW_STORES.set(editor, store);
  }
  return store;
}

const bindNonPrintingStores = (
  editor: Editor,
  state?: StateStore<NonPrintingState>,
  viewStore?: StateStore<NonPrintingViewState>
): void => {
  const session = getRawSession(editor);
  if (state) {
    const prior = NON_PRINTING_SESSION_STORES.get(session);
    if (prior && prior !== state) {
      state.set(prior.get());
    }
    NON_PRINTING_SESSION_STORES.set(session, state);
  }
  if (viewStore) {
    const priorView = NON_PRINTING_VIEW_STORES.get(editor);
    if (priorView && priorView !== viewStore) {
      const prevEnabled = priorView.get('enabled');
      if (prevEnabled !== null) {
        viewStore.set({ enabled: prevEnabled });
      }
    }
    NON_PRINTING_VIEW_STORES.set(editor, viewStore);
  }
};

/** Returns whether non-printing character decorations are currently enabled on `editor`. */
export function nonPrintingIsEnabled(editor: Editor): boolean {
  const viewEnabled = getNonPrintingViewStore(editor).get('enabled');
  return Boolean(
    viewEnabled ?? getNonPrintingSessionStore(editor).get('defaultEnabled')
  );
}

/** Sets non-printing character visibility for the current view on `editor`. */
export function nonPrintingSetEnabled(
  editor: Editor,
  enabled: boolean
): boolean {
  getNonPrintingViewStore(editor).set({ enabled });
  return enabled;
}

/** Toggles non-printing character visibility for the current view on `editor`. */
export function nonPrintingToggle(editor: Editor): boolean {
  return nonPrintingSetEnabled(editor, !nonPrintingIsEnabled(editor));
}

/** Headless plugin toggling visible non-printing whitespace and break marks. */
export const BaseNonPrintingPlugin = definePlugin({
  activate: ({ editor, state, viewStore }) => {
    bindNonPrintingStores(
      editor as Editor,
      state as StateStore<NonPrintingState>,
      viewStore as StateStore<NonPrintingViewState> | undefined
    );
  },
  api: ({ editor, state }) => {
    bindNonPrintingStores(editor, state);
    return {
      isEnabled: (): boolean => nonPrintingIsEnabled(editor),
      setEnabled: (enabled: boolean): boolean =>
        nonPrintingSetEnabled(editor, enabled),
      toggle: (): boolean => nonPrintingToggle(editor),
    };
  },
  commands: ({ editor }) => ({
    setEnabled: (enabled: boolean): boolean =>
      nonPrintingSetEnabled(editor, enabled),
    toggle: (): boolean => nonPrintingToggle(editor),
  }),
  initialViewState: (): NonPrintingViewState => ({ enabled: null }),
  decorate: {
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: (opts?: unknown) => void;
    }) => {
      const sync = () => refresh({ nodeKeys: 'all' });
      const stopView = getNonPrintingViewStore(editor).subscribe(sync);
      const stopSymbols = getNonPrintingSessionStore(editor).subscribe(sync);
      return () => {
        stopView();
        stopSymbols();
      };
    },
    read: ({
      editor,
      entry,
    }: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
    }) => {
      if (!nonPrintingIsEnabled(editor)) return EMPTY_DECORATIONS;
      const symbols = resolveNonPrintingSymbols(
        getNonPrintingSessionStore(editor).get('symbols')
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
      handler: ({ editor }: { readonly editor: Editor }): boolean =>
        nonPrintingToggle(editor),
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
