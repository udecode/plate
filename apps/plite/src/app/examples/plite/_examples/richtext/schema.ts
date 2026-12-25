import {
  type SchemaDescendant,
  type SchemaElementFor,
  type SchemaElementTypes,
  type SchemaText,
  type SchemaTextPropertyKeys,
  defineEditorSchema,
  property,
  schema,
} from 'platejs';
import { target } from 'platejs/core';

export const TEXT_MARK_TYPES = ['bold', 'italic', 'underline', 'code'] as const;
export type RichTextMark = (typeof TEXT_MARK_TYPES)[number];

const HOTKEYS = {
  'mod+b': 'bold',
  'mod+i': 'italic',
  'mod+u': 'underline',
  'mod+`': 'code',
} satisfies Record<string, RichTextMark>;

const LIST_TYPES = ['numbered-list', 'bulleted-list'] as const;
const TEXT_ALIGN_TYPES = ['left', 'center', 'right', 'justify'] as const;
const HEADING_TYPES = ['heading-one', 'heading-two'] as const;
const EXIT_ON_ENTER_TYPES = [...HEADING_TYPES, 'block-quote'] as const;

export const RichTextSchema = defineEditorSchema('richtextSchema', {
  elements: {
    'block-quote': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'bulleted-list': {
      content: schema.content.type('list-item', {
        default: { type: 'list-item' },
        min: 1,
      }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'heading-one': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'heading-two': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'list-item': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
    },
    'numbered-list': {
      content: schema.content.type('list-item', {
        default: { type: 'list-item' },
        min: 1,
      }),
      groups: ['alignable'],
      properties: { start: property.number() },
      slice: { preserveContext: true },
    },
    paragraph: {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
    },
  },
  groups: {
    alignable: {},
  },
  properties: [
    schema.elementProperty('align', property.string(), {
      target: target.group('alignable'),
      typeChange: 'preserve-if-allowed',
    }),
    ...TEXT_MARK_TYPES.map((mark) =>
      schema.textProperty(
        mark,
        property.boolean({ default: false, omitDefault: true }),
        { typeChange: 'preserve-if-allowed' }
      )
    ),
  ],
  root: schema.content.group('block', {
    default: { type: 'paragraph' },
    min: 1,
  }),
  unknown: 'reject',
});

export type RichTextElement = SchemaElementFor<typeof RichTextSchema>;
export type RichTextElementType = SchemaElementTypes<typeof RichTextSchema>;
export type RichTextDescendant = SchemaDescendant<typeof RichTextSchema>;
export type RichTextText = SchemaText<typeof RichTextSchema>;
export type RichTextTextKey = SchemaTextPropertyKeys<typeof RichTextSchema>;

export const RICH_TEXT_HTML_BLOCK_TYPES = new Set<RichTextElementType>([
  'block-quote',
  'bulleted-list',
  'heading-one',
  'heading-two',
  'list-item',
  'numbered-list',
  'paragraph',
]);

export type AlignType = (typeof TEXT_ALIGN_TYPES)[number];
export type ExitOnEnterType = (typeof EXIT_ON_ENTER_TYPES)[number];
export type ListType = (typeof LIST_TYPES)[number];
export type RichTextElementFormat = RichTextElementType | AlignType | ListType;

export const MARK_HOTKEYS = Object.entries(HOTKEYS);
export const BLOCK_HOTKEYS: Array<[string, RichTextElementFormat]> = [
  ['mod+alt+0', 'paragraph'],
  ['mod+alt+1', 'heading-one'],
  ['mod+alt+2', 'heading-two'],
  ['mod+shift+e', 'center'],
  ['mod+shift+j', 'justify'],
  ['mod+shift+l', 'left'],
  ['mod+shift+r', 'right'],
];
export const CLEAR_FORMATTING_HOTKEY = 'mod+\\';

export const isAlignType = (
  format: RichTextElementFormat
): format is AlignType => TEXT_ALIGN_TYPES.includes(format as AlignType);

export const isListType = (format: RichTextElementFormat): format is ListType =>
  LIST_TYPES.includes(format as ListType);

export const isExitOnEnterType = (
  format: RichTextElementFormat
): format is ExitOnEnterType =>
  EXIT_ON_ENTER_TYPES.includes(format as ExitOnEnterType);
