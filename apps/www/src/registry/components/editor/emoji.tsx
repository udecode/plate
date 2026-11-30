'use client';

import {
  BaseCodeBlockPlugin,
  BaseCodePlugin,
  defineInputRule,
  matchDelimitedInline,
} from 'platejs';
import {
  type EditableSiblingProps,
  type Editor,
  definePlugin,
} from 'platejs/react';

import {
  findExactShortcodeEmoji,
  recordFrequentEmoji,
  useEmojiSearch,
} from '@/registry/lib/emoji-data';

import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxItem,
  useInlineComboboxQuery,
} from './inline-combobox';

const EMOJI_QUERY_PATTERN = /^[\p{L}\p{N}_+\-:]$/u;
const EMOJI_SHORTCODE_PATTERN = /^[\p{L}\p{N}_+-]+$/u;

const isNotInCode = (editor: Editor) => {
  const codeBlock = editor.plugin(BaseCodeBlockPlugin);
  const code = editor.plugin(BaseCodePlugin);

  return (
    (!codeBlock.installed ||
      !editor.read.nodes.some({ type: BaseCodeBlockPlugin })) &&
    (!code.installed || !code.read.isActive())
  );
};

const emojiShortcodeRule = defineInputRule({
  target: 'insertText',
  trigger: ':',
  resolve: (context) => {
    const match = matchDelimitedInline(context, {
      boundaryRe: /\s/,
      close: ':',
      open: ':',
      requireClosingDelimiter: false,
    });

    if (!match || !EMOJI_SHORTCODE_PATTERN.test(match.content)) {
      return undefined;
    }

    const emoji = findExactShortcodeEmoji(match.content);

    return emoji ? { deleteRange: match.deleteRange, emoji } : undefined;
  },
  apply: ({ tx }, match) => {
    tx.text.delete({ at: match.deleteRange });
    tx.text.insert(match.emoji.emoji);
    recordFrequentEmoji(match.emoji);

    return undefined;
  },
});

export function EmojiCombobox({ editableRef }: EditableSiblingProps) {
  const { status } = useEmojiSearch(null);

  return (
    <InlineCombobox
      editableRef={editableRef}
      hideWhenNoValue
      loading={status === 'loading'}
      queryPattern={EMOJI_QUERY_PATTERN}
      trigger=":"
      triggerQuery={isNotInCode}
    >
      <EmojiComboboxContent />
    </InlineCombobox>
  );
}

function EmojiComboboxContent() {
  const query = useInlineComboboxQuery();
  const { results, status } = useEmojiSearch(query || null);

  return (
    <InlineComboboxContent>
      <InlineComboboxEmpty role={status === 'loading' ? 'status' : undefined}>
        {status === 'loading'
          ? 'Loading emoji…'
          : status === 'failed'
            ? 'Emoji unavailable'
            : 'No results'}
      </InlineComboboxEmpty>

      <InlineComboboxGroup>
        {results.map((emoji) => (
          <InlineComboboxItem
            key={emoji.emoji}
            className="gap-2"
            onClick={() => {
              recordFrequentEmoji({
                emoji: emoji.emoji,
                label: emoji.label,
                shortcode: emoji.shortcodes[0],
              });
            }}
            onSelect={(tx) => {
              tx.text.insert(emoji.emoji);
            }}
          >
            <span className="shrink-0">{emoji.emoji}</span>
            <span className="truncate">{emoji.label}</span>
            {emoji.shortcodes[0] ? (
              <span className="ms-auto shrink-0 font-mono text-xs text-muted-foreground">
                :{emoji.shortcodes[0]}:
              </span>
            ) : null}
          </InlineComboboxItem>
        ))}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

export const EmojiPlugin = definePlugin('emoji', {
  editOnly: true,
  inputRules: [emojiShortcodeRule],
});

export const EmojiKit = [
  EmojiPlugin.configure({ slots: { afterEditable: EmojiCombobox } }),
];
