import { schema } from '../../../facade';
import { definePlugin, type DefinitionOf } from '../../plugin';

export const BaseParagraphPlugin = definePlugin('paragraph', {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ decodeInlines, node }) => ({
          children: decodeInlines(node.children),
          type,
        }),
        encode: ({ encodeInlines }) => ({
          children: encodeInlines(),
          kind: 'paragraph',
        }),
        node: 'paragraph',
      },
      html: {
        decode: ({ element }) =>
          element.style.fontFamily === 'Consolas' ? undefined : {},
        encode: ({ content }) => ({ children: content, tag: 'p' }),
        match: [{ tag: 'p' }],
      },
    }),
  rules: {
    merge: { removeEmpty: true },
  },
  schema: {
    element: schema.element.textBlock(),
  },
});

export type BaseParagraphDefinition = DefinitionOf<typeof BaseParagraphPlugin>;
