import {
  type Editor,
  type Range,
  type SchemaElementFor,
  defineEditorSchema,
  pointsAfter,
  pointsBefore,
  property,
  rangeEdges,
  rangeIsCollapsed,
  rangesGet,
  schema,
  selectionGet,
  textString,
} from 'platejs';

import { richTextBlock } from '../rich-text-dom';
import { CHARACTERS } from './fixtures';

export const MentionSchema = defineEditorSchema('mentionsSchema', {
  elements: {
    mention: {
      properties: { character: property.string() },
      void: 'markable-inline',
    },
    paragraph: {
      content: schema.content.any(
        [schema.content.text(), schema.content.type('mention')],
        { default: 'text', min: 1 }
      ),
    },
  },
  properties: [
    schema.textProperty(
      'bold',
      property.boolean({ default: false, omitDefault: true })
    ),
    schema.textProperty(
      'code',
      property.boolean({ default: false, omitDefault: true })
    ),
    schema.textProperty(
      'italic',
      property.boolean({ default: false, omitDefault: true })
    ),
    schema.textProperty(
      'underline',
      property.boolean({ default: false, omitDefault: true })
    ),
  ],
  root: schema.content.type('paragraph', {
    default: { type: 'paragraph' },
    min: 1,
  }),
  unknown: 'reject',
});

export type MentionElement = SchemaElementFor<typeof MentionSchema, 'mention'>;

export const MENTIONS_DOM_SPEC = {
  element: (element: Parameters<typeof richTextBlock>[0]) =>
    element.type === 'mention' ? null : richTextBlock(element),
};

const MENTION_AFTER_PATTERN = /^(\s|$)/;
const MENTION_BEFORE_PATTERN = /(?:^|\s)@(\w+)$/;

export const filterMentionCharacters = (search: string) =>
  CHARACTERS.filter((c) =>
    c.toLowerCase().startsWith(search.toLowerCase())
  ).slice(0, 10);

export const findMentionMatch = (
  editor: Editor
): { range: Range; search: string } | null => {
  const selection = selectionGet(editor);

  if (selection && rangeIsCollapsed(selection)) {
    const [start] = rangeEdges(selection);
    const wordBefore = pointsBefore(editor, start, { unit: 'word' });
    const before = wordBefore && pointsBefore(editor, wordBefore);
    const beforeRange =
      before && rangesGet(editor, { anchor: before, focus: start });
    const beforeText = beforeRange && textString(editor, beforeRange);
    const beforeMatch = beforeText?.match(MENTION_BEFORE_PATTERN);
    const after = pointsAfter(editor, start);
    const afterRange = rangesGet(editor, start, after);
    const afterText = afterRange && textString(editor, afterRange);
    const afterMatch = afterText?.match(MENTION_AFTER_PATTERN);

    if (beforeMatch && afterMatch && beforeRange) {
      const mentionStart = {
        path: start.path,
        offset: start.offset - beforeMatch[1].length - 1,
      };

      const range = rangesGet(editor, {
        anchor: mentionStart,
        focus: start,
      });

      if (range) return { range, search: beforeMatch[1] };
    }
  }

  return null;
};
