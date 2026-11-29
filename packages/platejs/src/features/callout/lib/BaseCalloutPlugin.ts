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
