import {
  definePlugin,
  PLUGINS,
  property,
  type ElementOf,
  type NodeInsertOptions,
  txLocate,
  locateAt,
} from '../../../core';
import { formatDateValue, parseCanonicalDateValue } from './dateValue';
import { parseLegacyDateValue } from './legacyDateValue.internal';

const readDateText = (text: string) => {
  const trimmed = text.trim();

  return parseLegacyDateValue(trimmed) ?? trimmed;
};

export const BaseDatePlugin = definePlugin(PLUGINS.date, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ node }) => ({
          kind: 'text',
          text: node.value,
        }),
      },
      markdown: {
        tag: type,
        decode: ({ node, readTagAttributes }) => {
          const { attributes, properties } = readTagAttributes();
          const firstChild = node.children[0];
          const value =
            typeof attributes.text === 'string'
              ? attributes.text
              : readDateText(
                  typeof properties.value === 'string'
                    ? properties.value
                    : firstChild?.type === 'text'
                      ? firstChild.value
                      : ''
                );

          if (!value.trim()) return undefined;

          return {
            children: [{ text: '' }],
            type,
            value,
          };
        },
        encode: ({ encodeAttributes, node, preserve }) => {
          const { value } = node;

          if (parseCanonicalDateValue(value)) {
            return {
              attributes: encodeAttributes({ value }),
              children: [],
              name: type,
              type: 'mdxJsxTextElement',
            };
          }

          preserve('value');

          return {
            attributes: [{ name: 'text', type: 'mdxJsxAttribute', value }],
            children: [],
            name: type,
            type: 'mdxJsxTextElement',
          };
        },
      },
      html: {
        decode: ({ element, preserve, report }) => {
          const value = element.getAttribute('data-editor-html-date-value');

          if (value === null || value.trim().length === 0) {
            report({
              action: 'dropped',
              kind: 'element',
              message:
                'Plate HTML date element is missing a non-blank date value; it was omitted.',
            });

            return undefined;
          }
          preserve('data-editor-html-date', 'data-editor-html-date-value');

          return {
            children: [{ text: '' }],
            value,
          };
        },
        encode: ({ content, node, preserve }) => {
          if (typeof node.value !== 'string') return null;
          preserve('value');

          return {
            attributes: {
              'data-editor-html-date': 'true',
              'data-editor-html-date-value': node.value,
            },
            children: [content, { text: node.value }],
            tag: 'time',
          };
        },
        match: [{ attributes: { 'data-editor-html-date': true }, tag: 'time' }],
        priority: 10,
      },
    }),
  schema: {
    element: {
      selectable: false,
      properties: {
        value: property.string({
          required: true,
          validate: (value): value is string =>
            typeof value === 'string' && value.trim().length > 0,
          validationVersion: 1,
        }),
      },
      void: 'inline',
    },
  },
}).extend(({ schema: { type } }) => ({
  update: ({ tx }) => ({
    insert: txLocate(
      locateAt(1),
      (
        { value = new Date() }: { value?: Date | string } = {},
        options: NodeInsertOptions = {}
      ) => {
        const stored =
          value instanceof Date
            ? Number.isNaN(value.getTime())
              ? undefined
              : formatDateValue(value)
            : value.trim();

        if (!stored) return;

        tx.nodes.insert(
          [
            {
              children: [{ text: '' }],
              type,
              value: stored,
            },
            { text: ' ' },
          ],
          options
        );
      }
    ),
  }),
}));

export type DateElement = ElementOf<typeof BaseDatePlugin>;
