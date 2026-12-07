import {
  BaseParagraphPlugin,
  definePlugin,
  ElementApi,
  getInjectMatch,
  PLUGINS,
  property,
  schema,
  SelectionApi,
  target,
  type Editor,
  type Element,
  type Node,
  type NodeSetNodesOptions,
  type Path,
  type PluginFormatRegistry,
  type PluginTransaction,
  type WithNodeTarget,
  txLocate,
  locateAt,
} from '../../../core';
import { hasNonWritableAt } from '../../../facade';
import type { AnyBasePlugin } from '../../../lib/plugin/BasePlugin';
import { isSafeStyleValue } from '../../../lib/plugins/html/cssSafety.internal';
import { isHtmlBlockElement } from '../../../lib/plugins/html/htmlDom';
import { formatting } from './BaseFormattingPlugin';

const lineHeightRegex =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e([+-]?\d+))?(%|em)?$/i;

const isLineHeight = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const parseLineHeight = (text: string) => {
  const match = lineHeightRegex.exec(text.trim());

  if (!match) return undefined;

  const [, digits, exponent = '0', unit] = match;
  const value = Number(
    `${digits}e${Number(exponent) - (unit === '%' ? 2 : 0)}`
  );

  return isLineHeight(value) ? value : undefined;
};

const blockStyleUpdate =
  <TValue>(key: 'lineHeight' | 'textAlign') =>
  ({
    editor,
    plugin,
    tx,
  }: {
    editor: Editor;
    plugin: Pick<AnyBasePlugin, 'inject' | 'name' | 'targetPlugins'>;
    tx: PluginTransaction;
  }) => {
    const composeMatch = (
      options?: WithNodeTarget<NodeSetNodesOptions<Element>>
    ) => {
      const injectMatch = getInjectMatch(editor, plugin);
      const userMatch = options?.match;
      const root = tx.view.root();

      return {
        ...options,
        match: (node: Node, path: Path) =>
          ElementApi.isElement(node) &&
          injectMatch(node) &&
          !hasNonWritableAt(
            editor,
            SelectionApi.nodes([path], {
              mode: 'block',
              ...(root ? { root } : {}),
            })
          ) &&
          (!userMatch || userMatch(node, path)),
      };
    };

    return {
      clear: txLocate(
        locateAt(0),
        (options?: WithNodeTarget<NodeSetNodesOptions<Element>>) => {
          tx.nodes.unset(key, composeMatch(options));
        }
      ),
      set: txLocate(
        locateAt(1),
        (
          value: TValue,
          options?: WithNodeTarget<NodeSetNodesOptions<Element>>
        ) => {
          tx.nodes.set({ [key]: value }, composeMatch(options));
        }
      ),
    };
  };

export type Alignment =
  | 'center'
  | 'end'
  | 'justify'
  | 'left'
  | 'right'
  | 'start';

const ALIGNMENTS = [
  'center',
  'end',
  'justify',
  'left',
  'right',
  'start',
] as const satisfies readonly Alignment[];

const isAlignment = (value: unknown): value is Alignment =>
  typeof value === 'string' &&
  ALIGNMENTS.some((alignment) => alignment === value);

// Google Docs writes its default text style on every run it copies, and each run
// is a span that carries its whole style. So inside a Docs paste, a value equal
// to that default is not one the author picked, and only a span styles text.
// A heading run carries its level's default size and color instead.
const docsPastes = new WeakMap<Document, boolean>();

const markDocsPaste = ({ document }: { document: Document }) => {
  docsPastes.set(
    document,
    Boolean(document.body?.querySelector('[id^="docs-internal-guid"]'))
  );
};

const docsBlack = ['#000000', 'rgb(0,0,0)'];

const docsNormal = {
  backgroundColor: ['transparent'],
  color: docsBlack,
  fontFamily: ['arial', 'arial,sans-serif'],
  fontSize: ['11pt'],
};

const docsHeading = (fontSize: string, ...grey: string[]) => ({
  asHeading: {
    ...docsNormal,
    color: [...docsBlack, ...grey],
    fontSize: [fontSize],
  },
  asParagraph: {
    ...docsNormal,
    fontSize: docsNormal.fontSize.filter((size) => size === fontSize),
  },
});

const docsGrey = ['#666666', 'rgb(102,102,102)'];

const docsHeadings = new Map([
  ['H1', docsHeading('20pt')],
  ['H2', docsHeading('16pt')],
  ['H3', docsHeading('14pt', '#434343', 'rgb(67,67,67)')],
  ['H4', docsHeading('12pt', ...docsGrey)],
  ['H5', docsHeading('11pt', ...docsGrey)],
  ['H6', docsHeading('11pt', ...docsGrey)],
]);

const isDocsDefault = (value: string, defaults: readonly string[]) =>
  defaults.includes(value.replaceAll(/["'\s]/g, '').toLowerCase());

type DocsRunContext = Readonly<{
  element: Readonly<HTMLElement>;
  registry: PluginFormatRegistry;
  report: (diagnostic: {
    action: 'dropped';
    kind: 'style';
    message: string;
  }) => void;
}>;

const docsDefaults = (
  context: DocsRunContext,
  key: keyof typeof docsNormal
) => {
  const heading = context.element.closest('h1, h2, h3, h4, h5, h6');
  const headingStyle = heading && docsHeadings.get(heading.tagName);

  if (!headingStyle) return docsNormal[key];

  return context.registry.has(PLUGINS.heading)
    ? headingStyle.asHeading[key]
    : headingStyle.asParagraph[key];
};

const hasBackground = (element: HTMLElement | null) =>
  !!element?.style.backgroundColor &&
  !isDocsDefault(element.style.backgroundColor, docsNormal.backgroundColor);

const CSS_STYLE_NAMES: Record<keyof typeof docsNormal, string> = {
  backgroundColor: 'background-color',
  color: 'color',
  fontFamily: 'font-family',
  fontSize: 'font-size',
};

const decodeTextStyle = (
  context: DocsRunContext,
  key: keyof typeof docsNormal
) => {
  const { element, registry, report } = context;
  const value = element.style[key];

  if (!value) return undefined;
  if (
    key === 'backgroundColor' &&
    registry.has(PLUGINS.paragraphShading) &&
    isHtmlBlockElement(element)
  ) {
    return undefined;
  }
  if (!isSafeStyleValue(value)) {
    report({
      action: 'dropped',
      kind: 'style',
      message: `HTML style "${CSS_STYLE_NAMES[key]}" has an unsupported value; it was omitted.`,
    });

    return undefined;
  }
  if (docsPastes.get(element.ownerDocument) !== true) {
    return value;
  }
  if (element.tagName !== 'SPAN') return undefined;

  if (
    key === 'color' &&
    ((registry.has(PLUGINS.backgroundColor) && hasBackground(element)) ||
      (registry.has(PLUGINS.tableCell) &&
        hasBackground(element.closest('td, th'))))
  ) {
    return value;
  }

  return isDocsDefault(value, docsDefaults(context, key)) ? undefined : value;
};

const FONT_SIZE_PT_RE = /^(\d+(?:\.\d+)?|\.\d+)\s*(pt|px|em|rem)?$/i;

const parseFontSizePt = (value: string): number | undefined => {
  const match = FONT_SIZE_PT_RE.exec(value.trim());

  if (!match) return undefined;
  const amount = Number.parseFloat(match[1]);

  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = (match[2] ?? 'pt').toLowerCase();

  if (unit === 'px') return amount * 0.75;
  if (unit === 'em' || unit === 'rem') return amount * 12;

  return amount;
};

const isSafeStyleString = (value: unknown): value is string =>
  typeof value === 'string' && isSafeStyleValue(value);

const safeStyleMark = property.string({
  validate: isSafeStyleString,
  validationVersion: 1,
});

export const BaseFontBackgroundColorPlugin = definePlugin(
  PLUGINS.backgroundColor,
  {
    schema: { mark: safeStyleMark },
    formats: ({ defineFormats }) =>
      defineFormats({
        docx: {
          decode: ({ value }) => value,
          encode: ({ value }) =>
            typeof value === 'string' && value.trim().length > 0
              ? { backgroundColor: value }
              : null,
          mark: 'backgroundColor',
        },
        html: {
          prepareDocument: markDocsPaste,
          decode: (context) => decodeTextStyle(context, 'backgroundColor'),
          encode: ({ value }) => ({
            style: { backgroundColor: value },
            tag: 'span',
          }),
          match: [{ style: { backgroundColor: '*' } }],
        },

        markdown: { tag: 'span', style: 'background-color' },
      }),
    inject: {
      nodeProps: {
        styleKey: 'backgroundColor',
      },
    },
  }
);

export const BaseFontColorPlugin = definePlugin(PLUGINS.color, {
  schema: { mark: safeStyleMark },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ value }) => value,
        encode: ({ value }) =>
          typeof value === 'string' && value.trim().length > 0
            ? { color: value }
            : null,
        mark: 'color',
      },
      html: {
        prepareDocument: markDocsPaste,
        decode: (context) => decodeTextStyle(context, 'color'),
        encode: ({ value }) => ({
          style: { color: value },
          tag: 'span',
        }),
        match: [{ style: { color: '*' } }],
      },

      markdown: { tag: 'span', style: 'color' },
    }),
  inject: {
    nodeProps: {
      styleKey: 'color',
    },
  },
});

export const BaseFontFamilyPlugin = definePlugin(PLUGINS.fontFamily, {
  schema: { mark: safeStyleMark },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        encode: ({ value }) =>
          typeof value === 'string' && value.trim().length > 0
            ? { fontFamily: value }
            : null,
      },
      html: {
        prepareDocument: markDocsPaste,
        decode: (context) => decodeTextStyle(context, 'fontFamily'),
        encode: ({ value }) => ({
          style: { fontFamily: value },
          tag: 'span',
        }),
        match: [{ style: { fontFamily: '*' } }],
      },

      markdown: { tag: 'span', style: 'font-family' },
    }),
  inject: {
    nodeProps: {
      styleKey: 'fontFamily',
    },
  },
});

export const BaseFontSizePlugin = definePlugin(PLUGINS.fontSize, {
  schema: { mark: safeStyleMark },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        encode: ({ value }) => {
          const fontSizePt =
            typeof value === 'string' ? parseFontSizePt(value) : undefined;

          return fontSizePt === undefined ? null : { fontSizePt };
        },
      },
      html: {
        prepareDocument: markDocsPaste,
        decode: (context) => decodeTextStyle(context, 'fontSize'),
        encode: ({ value }) => ({
          style: { fontSize: value },
          tag: 'span',
        }),
        match: [{ style: { fontSize: '*' } }],
      },

      markdown: { tag: 'span', style: 'font-size' },
    }),
  inject: {
    nodeProps: {
      styleKey: 'fontSize',
    },
  },
});

/** Enables configurable line spacing on targeted block elements. */
export const BaseLineHeightPlugin = definePlugin(PLUGINS.lineHeight, {
  contributions: [formatting.of({ block: ['lineHeight'] })],
  schema: ({ targetElementTypes }) => ({
    properties: {
      lineHeight: schema.elementProperty(
        property.number({ validate: isLineHeight, validationVersion: 1 }),
        {
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
    },
  }),
  targetPlugins: [BaseParagraphPlugin],
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ props }) =>
          isLineHeight(props.lineHeight) ? props.lineHeight : undefined,
        encode: ({ value }) =>
          isLineHeight(value) ? { lineHeight: value } : null,
      },
      html: {
        decode: ({ element, report }) => {
          const text = element.style.lineHeight;
          const value = parseLineHeight(text);

          if (value === undefined) {
            report({
              action: 'dropped',
              kind: 'style',
              message: `HTML line height "${text}" is not a positive number, percent or em value; it was omitted.`,
            });
          }

          return value;
        },
        encode: ({ value }) => ({ style: { lineHeight: value } }),
        match: [{ style: { lineHeight: '*' } }],
      },
    }),
  inject: {
    isBlock: true,
    nodeProps: {
      styleKey: 'lineHeight',
    },
  },
  update: blockStyleUpdate<number>('lineHeight'),
});

const HTML_ALIGNMENT_ALIASES = new Map<string, Alignment>([
  ['-moz-center', 'center'],
  ['-moz-left', 'left'],
  ['-moz-right', 'right'],
  ['-webkit-center', 'center'],
  ['-webkit-left', 'left'],
  ['-webkit-right', 'right'],
]);

const IGNORED_HTML_ALIGNMENTS = new Set([
  'inherit',
  'initial',
  'revert',
  'revert-layer',
  'unset',
]);

const parseHtmlAlignment = (raw: string): Alignment | 'ignored' | undefined => {
  const normalized = raw.trim().toLowerCase();

  if (!normalized || IGNORED_HTML_ALIGNMENTS.has(normalized)) return 'ignored';
  if (isAlignment(normalized)) return normalized;

  return HTML_ALIGNMENT_ALIASES.get(normalized);
};

/** Creates a plugin that adds alignment functionality to the editor. */
export const BaseTextAlignPlugin = definePlugin(PLUGINS.textAlign, {
  contributions: [formatting.of({ block: ['textAlign'] })],
  schema: ({ targetElementTypes }) => ({
    properties: {
      textAlign: schema.elementProperty(property.enum(ALIGNMENTS), {
        target: target.types(targetElementTypes),
        typeChange: 'preserve-if-allowed',
      }),
    },
  }),
  targetPlugins: [BaseParagraphPlugin],
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        decode: ({ props }) =>
          props.align && isAlignment(props.align) ? props.align : undefined,
        encode: ({ value }) => (isAlignment(value) ? { align: value } : null),
      },
      html: {
        decode: ({ element, report }) => {
          const raw = element.style.textAlign;
          const parsed = parseHtmlAlignment(raw);

          if (parsed === 'ignored') return undefined;
          if (parsed === undefined) {
            report({
              action: 'dropped',
              kind: 'style',
              message: `HTML text alignment "${raw}" is not supported; it was omitted.`,
            });

            return undefined;
          }

          return parsed;
        },
        encode: ({ value }) => ({ style: { textAlign: value } }),
        match: [{ style: { textAlign: '*' } }],
      },
    }),
  inject: {
    isBlock: true,
    nodeProps: {
      styleKey: 'textAlign',
    },
  },
  update: blockStyleUpdate<Alignment>('textAlign'),
});
