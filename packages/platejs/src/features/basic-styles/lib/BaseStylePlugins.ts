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
import {
  isBrowserComputedStyleElement,
  isBrowserDefaultBackgroundColor,
  isBrowserDefaultFontFamily,
  isBrowserDefaultFontSize,
  isBrowserDefaultTextColor,
  isClipboardHtmlDocument,
} from '../../../lib/plugins/html/browserClipboardStyle.internal';
import { isSafeStyleValue } from '../../../lib/plugins/html/cssSafety.internal';
import { isHtmlBlockElement } from '../../../lib/plugins/html/htmlDom';
import { formatting } from './BaseFormattingPlugin';

const lineHeightRegex =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e([+-]?\d+))?(%|em)?$/i;

const isLineHeight = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isParagraphSpacing = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const MAX_HTML_SPACING_PX = 1000;
const CSS_SPACING_LENGTH_RE =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(px|pt|em|rem|in|cm|mm)$/i;

const cssSpacingUnitToPx = (
  amount: number,
  unit: string
): number | undefined => {
  switch (unit.trim().toLowerCase()) {
    case 'px': {
      return amount;
    }
    case 'pt': {
      return amount * (4 / 3);
    }
    case 'em':
    case 'rem': {
      return amount * 16;
    }
    case 'in': {
      return amount * 96;
    }
    case 'cm': {
      return (amount * 96) / 2.54;
    }
    case 'mm': {
      return (amount * 96) / 25.4;
    }
    default: {
      return undefined;
    }
  }
};

const parseHtmlSpacingPx = (styleValue: string): number | undefined => {
  const trimmed = styleValue.trim();

  if (!trimmed) return undefined;
  if (trimmed === '0' || trimmed === '+0' || trimmed === '-0') return 0;

  const parsed = CSS_SPACING_LENGTH_RE.exec(trimmed);

  if (!parsed) return undefined;

  const px = cssSpacingUnitToPx(Number(parsed[1]), parsed[2]);

  return px !== undefined &&
    Number.isFinite(px) &&
    px >= 0 &&
    px <= MAX_HTML_SPACING_PX
    ? px
    : undefined;
};

const HTML_SPACE_BEFORE_ATTR = 'data-editor-html-space-before';
const HTML_SPACE_AFTER_ATTR = 'data-editor-html-space-after';

/** Input for updating paragraph before/after vertical spacing in CSS pixels (`px`). */
export type ParagraphSpacingInput = Readonly<{
  after?: number | null;
  before?: number | null;
}>;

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
const templateMarginPastes = new WeakMap<Document, boolean>();

const markDocsPaste = ({ document }: { document: Document }) => {
  docsPastes.set(
    document,
    Boolean(document.body?.querySelector('[id^="docs-internal-guid"]'))
  );
};

const markTemplateMarginPaste = ({ document }: { document: Document }) => {
  markDocsPaste({ document });
  templateMarginPastes.set(
    document,
    Boolean(
      docsPastes.get(document) ||
      document.body?.querySelector('[data-editor-word-paste="true"]')
    )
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

const hasBrowserBackground = (element: HTMLElement | null) =>
  !!element?.style.backgroundColor &&
  !isBrowserDefaultBackgroundColor(element.style.backgroundColor);

const hasBrowserTableCellBackground = (element: HTMLElement | null) => {
  const raw = element?.style.backgroundColor || element?.style.background;

  return !!raw && !isBrowserDefaultBackgroundColor(raw);
};

const hasKeptTextBackground = (
  element: Readonly<HTMLElement>,
  registry: PluginFormatRegistry
): boolean => {
  const hasInlineBackground = registry.has(PLUGINS.backgroundColor);
  const hasParagraphShading = registry.has(PLUGINS.paragraphShading);

  if (hasInlineBackground || hasParagraphShading) {
    let current: HTMLElement | null = element;

    while (current) {
      const isBlock = isHtmlBlockElement(current);

      if (hasBrowserBackground(current)) {
        if (!isBlock && hasInlineBackground) return true;
        if (isBlock && (hasParagraphShading || hasInlineBackground)) {
          return true;
        }
      }
      if (isBlock) break;

      current = current.parentElement;
    }
  }

  if (registry.has(PLUGINS.tableCell)) {
    const cell = element.closest('td, th') as HTMLElement | null;

    if (hasBrowserTableCellBackground(cell)) {
      return true;
    }
  }

  return false;
};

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
    const isClipboardPaste = isClipboardHtmlDocument(element.ownerDocument);
    const isComputedStyle = isBrowserComputedStyleElement(element);

    if (!isClipboardPaste && !isComputedStyle) return value;

    if (key === 'backgroundColor') {
      return isBrowserDefaultBackgroundColor(value) ? undefined : value;
    }
    if (key === 'color') {
      if (hasKeptTextBackground(element, registry)) {
        return value;
      }

      return isBrowserDefaultTextColor(value) ? undefined : value;
    }
    if (!isComputedStyle) return value;

    if (key === 'fontSize') {
      return isBrowserDefaultFontSize(value) ? undefined : value;
    }
    if (key === 'fontFamily') {
      return isBrowserDefaultFontFamily(element, value) ? undefined : value;
    }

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

/** Enables configurable line spacing and paragraph before/after spacing on targeted block elements. */
export const BaseLineHeightPlugin = definePlugin(PLUGINS.lineHeight, {
  contributions: [
    formatting.of({ block: ['lineHeight', 'spaceBefore', 'spaceAfter'] }),
  ],
  schema: ({ targetElementTypes }) => ({
    properties: {
      lineHeight: schema.elementProperty(
        property.number({ validate: isLineHeight, validationVersion: 1 }),
        {
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
      spaceAfter: schema.elementProperty(
        property.number({ validate: isParagraphSpacing, validationVersion: 1 }),
        {
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
      spaceBefore: schema.elementProperty(
        property.number({ validate: isParagraphSpacing, validationVersion: 1 }),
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
      docx: [
        {
          decode: ({ props }) =>
            isLineHeight(props.lineHeight) ? props.lineHeight : undefined,
          encode: ({ value }) =>
            isLineHeight(value) ? { lineHeight: value } : null,
          property: 'lineHeight',
        },
        {
          decode: ({ props }) =>
            isParagraphSpacing(props.spaceBeforePx)
              ? props.spaceBeforePx
              : undefined,
          encode: ({ value }) =>
            isParagraphSpacing(value) ? { spaceBeforePx: value } : null,
          property: 'spaceBefore',
        },
        {
          decode: ({ props }) =>
            isParagraphSpacing(props.spaceAfterPx)
              ? props.spaceAfterPx
              : undefined,
          encode: ({ value }) =>
            isParagraphSpacing(value) ? { spaceAfterPx: value } : null,
          property: 'spaceAfter',
        },
      ],
      html: {
        prepareDocument: markTemplateMarginPaste,
        decode: ({ element, preserve, report }) => {
          const decoded: {
            lineHeight?: number;
            spaceAfter?: number;
            spaceBefore?: number;
          } = {};

          const text = element.style.lineHeight;

          if (text) {
            const value = parseLineHeight(text);

            if (value === undefined) {
              report({
                action: 'dropped',
                kind: 'style',
                message: `HTML line height "${text}" is not a positive number, percent or em value; it was omitted.`,
              });
            } else {
              decoded.lineHeight = value;
            }
          }

          const isTemplatePaste = Boolean(
            templateMarginPastes.get(element.ownerDocument)
          );

          const dataBefore = element.getAttribute(HTML_SPACE_BEFORE_ATTR);

          if (dataBefore !== null) {
            const parsed = Number(dataBefore);

            if (isParagraphSpacing(parsed)) {
              preserve(HTML_SPACE_BEFORE_ATTR);
              decoded.spaceBefore = parsed;
            }
          } else if (!isTemplatePaste && element.style.marginTop) {
            const parsed = parseHtmlSpacingPx(element.style.marginTop);

            if (parsed !== undefined && parsed > 0) {
              decoded.spaceBefore = parsed;
            }
          }

          const dataAfter = element.getAttribute(HTML_SPACE_AFTER_ATTR);

          if (dataAfter !== null) {
            const parsed = Number(dataAfter);

            if (isParagraphSpacing(parsed)) {
              preserve(HTML_SPACE_AFTER_ATTR);
              decoded.spaceAfter = parsed;
            }
          } else if (!isTemplatePaste && element.style.marginBottom) {
            const parsed = parseHtmlSpacingPx(element.style.marginBottom);

            if (parsed !== undefined && parsed > 0) {
              decoded.spaceAfter = parsed;
            }
          }

          return Object.keys(decoded).length > 0 ? decoded : undefined;
        },
        encode: ({ preserve, values }) => {
          const attributes: Record<string, string> = {};
          const style: Record<string, number | string> = {};

          if (isLineHeight(values.lineHeight)) {
            style.lineHeight = values.lineHeight;
            preserve('lineHeight');
          }
          if (isParagraphSpacing(values.spaceBefore)) {
            attributes[HTML_SPACE_BEFORE_ATTR] = String(values.spaceBefore);
            style.marginTop = `${values.spaceBefore}px`;
            preserve('spaceBefore');
          }
          if (isParagraphSpacing(values.spaceAfter)) {
            attributes[HTML_SPACE_AFTER_ATTR] = String(values.spaceAfter);
            style.marginBottom = `${values.spaceAfter}px`;
            preserve('spaceAfter');
          }

          if (
            Object.keys(attributes).length === 0 &&
            Object.keys(style).length === 0
          ) {
            return null;
          }

          return {
            ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
            ...(Object.keys(style).length > 0 ? { style } : {}),
          };
        },
        match: [
          { attributes: { [HTML_SPACE_BEFORE_ATTR]: true } },
          { attributes: { [HTML_SPACE_AFTER_ATTR]: true } },
          { style: { lineHeight: '*' } },
          { style: { marginTop: '*' } },
          { style: { marginBottom: '*' } },
        ],
      },
    }),
  inject: {
    isBlock: true,
    nodeProps: {
      nodeKey: 'lineHeight',
      styleKey: 'lineHeight',
      transformProps: ({ element, props }) => {
        if (!element) return props;

        const nextStyle: Record<string, unknown> = {
          ...(props.style as Record<string, unknown> | undefined),
        };
        let changed = false;

        if (isLineHeight(element.lineHeight)) {
          nextStyle.lineHeight = element.lineHeight;
          changed = true;
        }
        if (isParagraphSpacing(element.spaceBefore)) {
          nextStyle.marginTop = `${element.spaceBefore}px`;
          changed = true;
        }
        if (isParagraphSpacing(element.spaceAfter)) {
          nextStyle.marginBottom = `${element.spaceAfter}px`;
          changed = true;
        }

        return changed ? { ...props, style: nextStyle } : props;
      },
    },
  },
  update: ({ editor, plugin, tx }) => {
    const base = blockStyleUpdate<number>('lineHeight')({ editor, plugin, tx });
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

    const setSpacing = (
      spacing: ParagraphSpacingInput,
      options?: WithNodeTarget<NodeSetNodesOptions<Element>>
    ): boolean => {
      const matchOptions = composeMatch(options);
      const entries = tx.nodes.blocks(matchOptions);

      if (entries.length === 0) return false;

      let changed = false;

      for (const [node] of entries) {
        if (!ElementApi.isElement(node)) continue;

        const key = tx.key(node);

        if (!key) continue;

        const toSet: Record<string, number> = {};
        const toUnset: string[] = [];

        if (spacing.before === null) {
          if (node.spaceBefore !== undefined) toUnset.push('spaceBefore');
        } else if (
          spacing.before !== undefined &&
          isParagraphSpacing(spacing.before) &&
          node.spaceBefore !== spacing.before
        ) {
          toSet.spaceBefore = spacing.before;
        }

        if (spacing.after === null) {
          if (node.spaceAfter !== undefined) toUnset.push('spaceAfter');
        } else if (
          spacing.after !== undefined &&
          isParagraphSpacing(spacing.after) &&
          node.spaceAfter !== spacing.after
        ) {
          toSet.spaceAfter = spacing.after;
        }

        if (Object.keys(toSet).length > 0) {
          tx.nodes.set(toSet, { at: key });
          changed = true;
        }
        if (toUnset.length > 0) {
          tx.nodes.unset(toUnset, { at: key });
          changed = true;
        }
      }

      return changed;
    };

    const clearSpacing = (
      options?: WithNodeTarget<NodeSetNodesOptions<Element>>
    ): boolean => setSpacing({ after: null, before: null }, options);

    return {
      ...base,
      clearSpacing: txLocate(locateAt(0), clearSpacing),
      setSpacing: txLocate(locateAt(1), setSpacing),
    };
  },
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
        decode: ({ element, preserve, report }) => {
          const styleRaw = element.style.textAlign;
          const attrRaw = styleRaw ? null : element.getAttribute('align');
          const raw = styleRaw || attrRaw || '';
          const parsed = parseHtmlAlignment(raw);

          if (parsed === 'ignored') {
            if (attrRaw !== null) preserve('align');

            return undefined;
          }
          if (parsed === undefined) {
            report({
              action: 'dropped',
              kind: styleRaw ? 'style' : 'attribute',
              message: `HTML text alignment "${raw}" is not supported; it was omitted.`,
            });

            return undefined;
          }

          if (parsed === 'start' && isBrowserComputedStyleElement(element)) {
            return undefined;
          }
          if (attrRaw !== null) preserve('align');

          return parsed;
        },
        encode: ({ value }) => ({ style: { textAlign: value } }),
        match: [{ style: { textAlign: '*' } }, { attributes: { align: true } }],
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
