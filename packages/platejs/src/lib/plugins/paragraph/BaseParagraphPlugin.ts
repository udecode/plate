import { schema } from '../../../facade';
import { definePlugin, type DefinitionOf } from '../../plugin';

export const BaseParagraphPlugin = definePlugin('paragraph', {
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        encode: ({ encodeInlines }) => ({
          children: encodeInlines(),
          kind: 'paragraph',
        }),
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
