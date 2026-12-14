import {
  BaseParagraphPlugin,
  definePlugin,
  ElementApi,
  getInjectMatch,
  locateAt,
  PLUGINS,
  property,
  schema,
  SelectionApi,
  target,
  txLocate,
  type Editor,
  type Element,
  type Node,
  type NodeSetNodesOptions,
  type Path,
  type PluginTransaction,
  type WithNodeTarget,
} from '../../../core';
import { hasNonWritableAt } from '../../../facade';
import type { AnyBasePlugin } from '../../../lib/plugin/BasePlugin';
import {
  isBrowserComputedStyleElement,
  isBrowserDefaultBackgroundColor,
  isClipboardHtmlDocument,
} from '../../../lib/plugins/html/browserClipboardStyle.internal';
import { isSafeStyleValue } from '../../../lib/plugins/html/cssSafety.internal';
import { formatting } from './BaseFormattingPlugin';
import {
  areParagraphBordersEqual,
  buildBorderRenderStyle,
  DATA_HTML_BETWEEN,
  DATA_HTML_BORDER,
  decodeStyledParagraphMarkdown,
  encodeStyledParagraphMarkdown,
  extractBorderFromStyleMap,
  formatBorderStroke,
  hasOuterBorderSide,
  isParagraphBorder,
  isParagraphShading,
  isSameVisualGroup,
  normalizeParagraphBorder,
  normalizeParagraphShading,
  PARAGRAPH_BORDER_STYLES,
  readAdjacentSiblings,
  readHtmlElementBorderStyles,
  roundCssNumber,
  type ParagraphBorder,
  type ParagraphBorderStyle,
} from './paragraphStyle';

const composeBlockStyleMatch = (
  editor: Editor,
  plugin: Pick<AnyBasePlugin, 'inject' | 'name' | 'targetPlugins'>,
  tx: PluginTransaction,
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

export {
  areParagraphBordersEqual,
  isParagraphBorder,
  isParagraphShading,
  normalizeParagraphBorder,
  normalizeParagraphShading,
  PARAGRAPH_BORDER_STYLES,
  type ParagraphBorder,
  type ParagraphBorderStyle,
};

/**
 * Block-level paragraph borders (`top`, `bottom`, `left`, `right`, `between`,
 * stroke width, dash style, color, and padding) with adjacent-paragraph border
 * collapsing across editable, static, HTML, and Markdown views.
 */
export const BaseParagraphBorderPlugin = definePlugin(PLUGINS.paragraphBorder, {
  contributions: [formatting.of({ block: ['paragraphBorder'] })],
  schema: ({ targetElementTypes }) => ({
    properties: {
      paragraphBorder: schema.elementProperty(
        property.json({
          validate: isParagraphBorder,
          validationVersion: 1,
        }),
        {
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
        }
      ),
    },
  }),
  targetPlugins: [BaseParagraphPlugin],
  formats: ({ defineFormats }) => [
    defineFormats({
      html: {
        decode: ({ element, preserve, report }) => {
          const betweenAttr = element.getAttribute(DATA_HTML_BETWEEN);
          const borderAttr = element.getAttribute(DATA_HTML_BORDER);
          const styles = readHtmlElementBorderStyles(element);

          const decoded = extractBorderFromStyleMap(
            styles,
            {
              ...(betweenAttr !== null ? { betweenAttr } : {}),
              ...(borderAttr !== null ? { borderAttr } : {}),
            },
            (propertyName) => {
              report({
                action: 'dropped',
                kind: 'style',
                message: `HTML style "${propertyName}" has an unsupported value; it was omitted.`,
              });
            }
          );

          if (!decoded) return undefined;
          if (betweenAttr !== null) preserve(DATA_HTML_BETWEEN);
          if (borderAttr !== null) preserve(DATA_HTML_BORDER);

          return decoded;
        },
        encode: ({ value }) => {
          if (!isParagraphBorder(value)) return null;

          const stroke = formatBorderStroke(value);
          const style: Record<string, string> = {};
          const attributes: Record<string, string> = {};

          if (value.top) style.borderTop = stroke;
          if (value.bottom) style.borderBottom = stroke;
          if (value.left) style.borderLeft = stroke;
          if (value.right) style.borderRight = stroke;
          if (value.padding !== undefined) {
            style.padding = `${roundCssNumber(value.padding)}px`;
          }
          if (value.between) {
            attributes[DATA_HTML_BETWEEN] = 'true';
            if (!hasOuterBorderSide(value)) {
              attributes[DATA_HTML_BORDER] = stroke;
            }
          }

          return {
            ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
            ...(Object.keys(style).length > 0 ? { style } : {}),
          };
        },
        match: [
          { style: { border: '*' } },
          { style: { borderTop: '*' } },
          { style: { borderBottom: '*' } },
          { style: { borderLeft: '*' } },
          { style: { borderRight: '*' } },
          { style: { borderTopWidth: '*' } },
          { style: { borderBottomWidth: '*' } },
          { style: { borderLeftWidth: '*' } },
          { style: { borderRightWidth: '*' } },
          { style: { borderTopStyle: '*' } },
          { style: { borderBottomStyle: '*' } },
          { style: { borderLeftStyle: '*' } },
          { style: { borderRightStyle: '*' } },
          { attributes: { [DATA_HTML_BETWEEN]: true } },
          { attributes: { [DATA_HTML_BORDER]: true } },
        ],
      },
    }),
    defineFormats(BaseParagraphPlugin, {
      markdown: {
        decode: decodeStyledParagraphMarkdown,
        encode: ({
          encodePhrasing,
          node,
          preserve,
          readPlainInline,
          registry,
        }) =>
          encodeStyledParagraphMarkdown({
            encodePhrasing,
            node,
            preserve: (...keys) => {
              (preserve as (...items: readonly string[]) => void)(...keys);
            },
            readPlainInline,
            registry,
          }),
        priority: 20,
        tag: 'p',
      },
    }),
  ],
  inject: {
    isBlock: true,
    nodeProps: {
      nodeKey: 'paragraphBorder',
      transformProps: ({
        attributes,
        editor,
        element,
        nodeValue,
        path,
        plugin,
        props,
      }) => {
        if (!element || !isParagraphBorder(nodeValue)) return props;

        const { next, prev } = readAdjacentSiblings(
          editor,
          element,
          path,
          attributes
        );
        const sameAsPrev = isSameVisualGroup(element, prev, plugin, editor);
        const sameAsNext = isSameVisualGroup(element, next, plugin, editor);
        const borderStyle = buildBorderRenderStyle(
          nodeValue,
          sameAsPrev,
          sameAsNext
        );

        return {
          ...props,
          'data-editor-paragraph-border': 'true',
          ...(sameAsPrev && nodeValue.between
            ? { 'data-editor-paragraph-border-between': 'true' }
            : {}),
          style: {
            ...(props.style as Record<string, unknown> | undefined),
            ...borderStyle,
          },
        };
      },
    },
  },
  update: ({ editor, plugin, tx }) => ({
    clear: txLocate(
      locateAt(0),
      (options?: WithNodeTarget<NodeSetNodesOptions<Element>>) => {
        tx.nodes.unset(
          'paragraphBorder',
          composeBlockStyleMatch(editor, plugin, tx, options)
        );
      }
    ),
    set: txLocate(
      locateAt(1),
      (
        value: ParagraphBorder,
        options?: WithNodeTarget<NodeSetNodesOptions<Element>>
      ) => {
        const normalized = normalizeParagraphBorder(value);
        const matchOptions = composeBlockStyleMatch(
          editor,
          plugin,
          tx,
          options
        );

        if (!normalized) {
          tx.nodes.unset('paragraphBorder', matchOptions);

          return;
        }

        tx.nodes.set({ paragraphBorder: normalized }, matchOptions);
      }
    ),
  }),
});

/**
 * Full-width block background shading stored on targeted block elements,
 * distinct from inline text highlight marks, with HTML, Markdown, and static
 * rendering parity.
 */
export const BaseParagraphShadingPlugin = definePlugin(
  PLUGINS.paragraphShading,
  {
    contributions: [formatting.of({ block: ['paragraphShading'] })],
    schema: ({ targetElementTypes }) => ({
      properties: {
        paragraphShading: schema.elementProperty(
          property.string({
            validate: isParagraphShading,
            validationVersion: 1,
          }),
          {
            target: target.types(targetElementTypes),
            typeChange: 'preserve-if-allowed',
          }
        ),
      },
    }),
    targetPlugins: [BaseParagraphPlugin],
    formats: ({ defineFormats }) => [
      defineFormats({
        html: {
          decode: ({ element, report }) => {
            const raw = element.style.backgroundColor;

            if (!raw) return undefined;
            if (!isSafeStyleValue(raw)) {
              report({
                action: 'dropped',
                kind: 'style',
                message:
                  'HTML style "background-color" has an unsupported value; it was omitted.',
              });

              return undefined;
            }

            if (
              (isClipboardHtmlDocument(element.ownerDocument) ||
                isBrowserComputedStyleElement(element)) &&
              isBrowserDefaultBackgroundColor(raw)
            ) {
              return undefined;
            }

            return normalizeParagraphShading(raw);
          },
          encode: ({ value }) =>
            isParagraphShading(value)
              ? { style: { backgroundColor: value } }
              : null,
          match: [{ style: { backgroundColor: '*' } }],
        },
      }),
      defineFormats(BaseParagraphPlugin, {
        markdown: {
          decode: decodeStyledParagraphMarkdown,
          encode: ({
            encodePhrasing,
            node,
            preserve,
            readPlainInline,
            registry,
          }) =>
            encodeStyledParagraphMarkdown({
              encodePhrasing,
              node,
              preserve: (...keys) => {
                (preserve as (...items: readonly string[]) => void)(...keys);
              },
              readPlainInline,
              registry,
            }),
          priority: 10,
          tag: 'p',
        },
      }),
    ],
    inject: {
      isBlock: true,
      nodeProps: {
        nodeKey: 'paragraphShading',
        transformProps: ({
          attributes,
          editor,
          element,
          nodeValue,
          path,
          plugin,
          props,
        }) => {
          if (!element || !isParagraphShading(nodeValue)) return props;

          const { next, prev } = readAdjacentSiblings(
            editor,
            element,
            path,
            attributes
          );
          const sameAsPrev = isSameVisualGroup(element, prev, plugin, editor);
          const sameAsNext = isSameVisualGroup(element, next, plugin, editor);

          return {
            ...props,
            'data-editor-paragraph-shading': 'true',
            style: {
              ...(props.style as Record<string, unknown> | undefined),
              backgroundColor: nodeValue,
              ...(sameAsPrev ? { marginTop: 0 } : {}),
              ...(sameAsNext ? { marginBottom: 0 } : {}),
            },
          };
        },
      },
    },
    update: ({ editor, plugin, tx }) => ({
      clear: txLocate(
        locateAt(0),
        (options?: WithNodeTarget<NodeSetNodesOptions<Element>>) => {
          tx.nodes.unset(
            'paragraphShading',
            composeBlockStyleMatch(editor, plugin, tx, options)
          );
        }
      ),
      set: txLocate(
        locateAt(1),
        (
          value: string,
          options?: WithNodeTarget<NodeSetNodesOptions<Element>>
        ) => {
          const normalized = normalizeParagraphShading(value);
          const matchOptions = composeBlockStyleMatch(
            editor,
            plugin,
            tx,
            options
          );

          if (!normalized) {
            tx.nodes.unset('paragraphShading', matchOptions);

            return;
          }

          tx.nodes.set({ paragraphShading: normalized }, matchOptions);
        }
      ),
    }),
  }
);
