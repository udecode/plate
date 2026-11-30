import {
  definePlugin,
  PLUGINS,
  property,
  type ElementOf,
  type NodeInsertOptions,
  txLocate,
  locateAt,
} from '../../../core';
import { formatDateValue } from './dateValue';
import { parseLegacyDateValue } from './legacyDateValue.internal';

const CANONICAL_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isCanonicalDateValue = (value: string) => {
  const match = CANONICAL_DATE_REGEX.exec(value);

  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

const formatUtcDateValue = (date: Date) =>
  `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(
    date.getUTCMonth() + 1
  ).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;

const readGoogleDocsDateValue = (raw: string): string | undefined => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  const entry = Array.isArray(parsed)
    ? parsed.length === 1
      ? parsed[0]
      : undefined
    : parsed;

  if (!isRecord(entry) || entry.type !== 'date' || !isRecord(entry.dat_df)) {
    return undefined;
  }

  const { dat_df: datDf } = entry;
  const dfieTs = isRecord(datDf.dfie_ts) ? datDf.dfie_ts : undefined;
  const tv = dfieTs && isRecord(dfieTs.tv) ? dfieTs.tv : undefined;

  if (tv && typeof tv.tv_s === 'number' && Number.isFinite(tv.tv_s)) {
    const date = new Date(tv.tv_s * 1000);

    if (!Number.isNaN(date.getTime())) return formatUtcDateValue(date);
  }

  if (typeof datDf.dfie_dt === 'string') {
    const trimmed = datDf.dfie_dt.trim();

    if (isCanonicalDateValue(trimmed)) return trimmed;

    const ms = Date.parse(trimmed);

    if (!Number.isNaN(ms)) {
      const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(trimmed);

      return hasExplicitZone
        ? formatUtcDateValue(new Date(ms))
        : formatDateValue(new Date(ms));
    }
  }

  return undefined;
};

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

          if (isCanonicalDateValue(value)) {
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
          if (element.hasAttribute('data-editor-html-date')) {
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
            if (element.hasAttribute('datetime')) preserve('datetime');

            return {
              children: [{ text: '' }],
              value,
            };
          }

          const richLinks = element.getAttribute('data-rich-links');

          if (richLinks === null) return undefined;

          const value = readGoogleDocsDateValue(richLinks);

          if (!value) return undefined;

          preserve('data-rich-links');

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
              ...(isCanonicalDateValue(node.value)
                ? { datetime: node.value }
                : {}),
            },
            children: [content, { text: node.value }],
            tag: 'time',
          };
        },
        match: [
          { attributes: { 'data-editor-html-date': true }, tag: 'time' },
          { attributes: { 'data-rich-links': true }, tag: 'span' },
        ],
        priority: 8,
      },
      plainText: {
        encode: ({ node }) => node.value,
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
