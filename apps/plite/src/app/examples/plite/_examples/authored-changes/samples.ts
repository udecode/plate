import {
  InsertBreak,
  definePlugin,
  nodesAbove,
  override,
  property,
  schema,
  schemaContribution,
  selectionGet,
  textInsert,
} from 'platejs';
import { history } from 'platejs/history';

export const historyPlugin = history();

export const inlineSchema = definePlugin({
  key: 'authoredExampleInlineSchema',
  build() {
    return [
      schemaContribution(
        {
          unknown: 'preserve',
          elements: {
            code: { content: schema.content.text({ min: 1, max: 1 }) },
            mention: {
              properties: { label: property.string() },
              void: 'markable-inline',
            },
            media: {
              properties: { label: property.string() },
              void: 'block',
            },
            link: {
              content: schema.content.text({ default: 'text', min: 1 }),
              inline: true,
            },
            paragraph: schema.element.textBlock(),
          },
          root: schema.content.openBlocks({
            default: { type: 'paragraph' },
          }),
        },
        'authoredExampleInlineSchema'
      ),
    ];
  },
});

export const codeLines = definePlugin({
  key: 'authoredExampleCodeLines',
  build: () => [
    override(InsertBreak, ({ next, tx }) => {
      const selection = selectionGet(tx);

      if (!selection || !nodesAbove(tx, { at: selection, type: 'code' })) {
        return next();
      }

      textInsert(tx, '\n', { at: selection });
      return true;
    }),
  ],
});

export const proposal = { intent: 'propose' } as const;
export const acceptedPreview = { preview: 'accepted' } as const;

export const paragraph = (text: string) => ({
  type: 'paragraph',
  children: [{ text }],
});

export const samples = {
  'media-first': {
    label: 'Media at document start',
    value: [
      { type: 'media', label: 'Preview', children: [{ text: '' }] },
      paragraph('AB'),
    ],
  },
  'media-last': {
    label: 'Media at document end',
    value: [
      paragraph('AB'),
      { type: 'media', label: 'Preview', children: [{ text: '' }] },
    ],
  },
  'media-only': {
    label: 'One media block',
    value: [{ type: 'media', label: 'Preview', children: [{ text: '' }] }],
  },
  atomics: {
    label: 'Mentions and media',
    value: [
      {
        type: 'paragraph',
        children: [
          { text: 'A' },
          { type: 'mention', label: 'Alice', children: [{ text: '' }] },
          { text: 'B' },
        ],
      },
      { type: 'media', label: 'Preview', children: [{ text: '' }] },
      paragraph('CD'),
    ],
  },
  codemirror: {
    label: 'CodeMirror',
    value: [{ type: 'code', children: [{ text: 'AB' }] }],
  },
  'codemirror-boundaries': {
    label: 'CodeMirror and paragraphs',
    value: [
      paragraph('EF'),
      { type: 'code', children: [{ text: 'AB' }] },
      paragraph('CD'),
    ],
  },
  'external-text': {
    label: 'External text editor',
    value: [{ type: 'code', children: [{ text: 'AB' }] }],
  },
  paragraphs: {
    label: 'Paragraphs',
    value: [
      paragraph('A shared draft.'),
      paragraph('Select a phrase, type a replacement, and review the result.'),
    ],
  },
  'quote-suffix': {
    label: 'Paragraph and quote',
    value: [paragraph('AB'), { type: 'quote', children: [paragraph('CD')] }],
  },
  'quote-prefix': {
    label: 'Quote and paragraph',
    value: [{ type: 'quote', children: [paragraph('AB')] }, paragraph('CD')],
  },
  'two-quotes': {
    label: 'Two quotes',
    value: [
      { type: 'quote', children: [paragraph('AB')] },
      { type: 'quote', children: [paragraph('CD')] },
    ],
  },
  'table-cell': {
    label: 'Paragraphs in a table cell',
    value: [
      {
        type: 'table',
        children: [
          {
            type: 'table-row',
            children: [
              {
                type: 'table-cell',
                children: [paragraph('AB'), paragraph('CD')],
              },
              { type: 'table-cell', children: [paragraph('Other cell')] },
            ],
          },
        ],
      },
    ],
  },
  'named-root': {
    label: 'Quotes in a named root',
    value: {
      children: [paragraph('Main document')],
      roots: {
        notes: [
          { type: 'quote', children: [paragraph('AB')] },
          { type: 'quote', children: [paragraph('CD')] },
        ],
      },
    },
  },
  link: {
    label: 'Inline link',
    value: [
      {
        type: 'paragraph',
        children: [
          { text: 'A' },
          { type: 'link', url: '/docs', children: [{ text: 'BC' }] },
          { text: 'D' },
        ],
      },
    ],
  },
};

export type SampleKey = keyof typeof samples;

const SAMPLE_KEYS = new Set<string>(Object.keys(samples));

export const isSampleKey = (value: string): value is SampleKey =>
  SAMPLE_KEYS.has(value);

export const readInitialSample = (): SampleKey => {
  if (typeof window === 'undefined') return 'paragraphs';
  const param = new URLSearchParams(window.location.search).get('sample');
  if (param && isSampleKey(param)) {
    return param;
  }
  return 'paragraphs';
};
