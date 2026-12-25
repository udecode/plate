'use client';

import {
  defineInputRule,
  matchDelimitedInline,
  textDelete,
  textInsert,
  editOnlyFacet,
  inputRuleFacet,
  provide,
  slotFacet,
} from 'platejs';
import { type EditableSiblingProps, definePlugin } from 'platejs/react';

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
  useInlineComboboxMatch,
  useInlineComboboxQuery,
} from './inline-combobox';

const EMOJI_QUERY_PATTERN = /^[\p{L}\p{N}_+\-:]$/u;
const EMOJI_SHORTCODE_PATTERN = /^[\p{L}\p{N}_+-]+$/u;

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
    textDelete(tx, { at: match.deleteRange });
    textInsert(tx, match.emoji.emoji);
    recordFrequentEmoji(match.emoji);

    return undefined;
  },
});

export function EmojiCombobox({
  editableRef,
  placement,
}: EditableSiblingProps & {
  /** Preferred Floating UI placement for the popover. */
  placement?: React.ComponentProps<typeof InlineComboboxContent>['placement'];
}) {
  useEmojiSearch(null);

  return (
    <InlineCombobox
      editableRef={editableRef}
      queryPattern={EMOJI_QUERY_PATTERN}
      trigger=":"
    >
      <EmojiComboboxContent placement={placement} />
    </InlineCombobox>
  );
}

function EmojiComboboxContent({
  placement,
}: {
  placement?: React.ComponentProps<typeof InlineComboboxContent>['placement'];
}) {
  const match = useInlineComboboxMatch();
  const query = useInlineComboboxQuery();
  const { results, status } = useEmojiSearch(match ? query : null);
  const busy = query.length > 0 && status === 'loading';

  return (
    <InlineComboboxContent aria-busy={busy || undefined} placement={placement}>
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
              textInsert(tx, emoji.emoji);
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

export const EmojiPlugin = definePlugin({
  key: 'emoji',
  build() {
    return [
      provide(editOnlyFacet, { key: 'emoji', policy: true }),
      provide(inputRuleFacet, emojiShortcodeRule),
    ];
  },
});

export const EmojiKit = [
  EmojiPlugin,
  provide(slotFacet, {
    component: EmojiCombobox,
    name: 'afterEditable',
    pluginKey: EmojiPlugin.key,
  }),
];
