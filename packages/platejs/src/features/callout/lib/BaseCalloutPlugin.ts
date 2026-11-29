import {
  definePlugin,
  type ElementOf,
  property,
  schema,
  PLUGINS,
} from '../../../core';

const DEFAULT_CALLOUT_ICON = '💡';

export const BaseCalloutPlugin = definePlugin(PLUGINS.callout, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ encodeInlines, node }) => ({
          ...(node.backgroundColor
            ? { backgroundColor: node.backgroundColor }
            : {}),
          children: [{ children: encodeInlines(), kind: 'paragraph' }],
          icon: node.icon || DEFAULT_CALLOUT_ICON,
          kind: 'callout',
        }),
      },
      html: {
        decode: ({ element, preserve }) => {
          preserve(
            'data-editor-html-callout',
            'data-editor-html-callout-background-color',
            'data-editor-html-callout-icon',
            'data-editor-html-callout-variant'
          );
          const backgroundColor = element.getAttribute(
            'data-editor-html-callout-background-color'
          );
          const icon = element.getAttribute('data-editor-html-callout-icon');
          const variant = element.getAttribute(
            'data-editor-html-callout-variant'
          );

          return {
            ...(backgroundColor !== null ? { backgroundColor } : {}),
            ...(icon !== null ? { icon } : {}),
            ...(variant !== null ? { variant } : {}),
          };
        },
        encode: ({ content, node, preserve }) => {
          preserve('backgroundColor', 'icon', 'variant');

          return {
            attributes: {
              'data-editor-html-callout': 'true',
              'data-editor-html-callout-background-color': node.backgroundColor,
              'data-editor-html-callout-icon': node.icon,
              'data-editor-html-callout-variant': node.variant,
            },
            children: content,
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-callout': true }, tag: 'div' },
        ],
        priority: 24,
      },
      markdown: { tag: type },
    }),
  schema: {
    element: schema.element.textBlock({
      ownsExit: true,
      properties: {
        backgroundColor: property.string(),
        icon: property.string({
          default: DEFAULT_CALLOUT_ICON,
          omitDefault: false,
        }),
        variant: property.string(),
      },
    }),
  },

  rules: {
    break: {
      default: 'lineBreak',
      empty: 'reset',
      emptyLineEnd: 'deleteExit',
    },
    delete: {
      start: 'reset',
    },
  },
});

export type CalloutElement = ElementOf<typeof BaseCalloutPlugin>;
