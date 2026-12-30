'use client';

import {
  defineInputRule,
  definePlugin,
  deleteRange,
  ends,
  type InputRule,
  insertText,
  span,
} from 'platejs';
import { type SlotProps, slotView } from 'platejs/react';
import * as React from 'react';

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
const EMOJI_SHORTCODE_RE = /(?:^|\s):([\p{L}\p{N}_+-]+):$/u;

const emojiShortcodeRule: InputRule = {
  match: EMOJI_SHORTCODE_RE,
  pluginKey: 'emoji',
  run: ({ match, range, tx }) => {
    const shortcode = match[1];
    if (!shortcode) return false;
    const emoji = findExactShortcodeEmoji(shortcode);
    if (!emoji) return false;
    const { to, root } = ends(range);
    const tokenLen = shortcode.length + 2;
    deleteRange(tx, span(to - tokenLen, to, root));
    insertText(tx, emoji.emoji);
    recordFrequentEmoji(emoji);
    return true;
  },
};

export function EmojiCombobox({
  mounted,
  placement,
}: SlotProps & {
  /** Preferred Floating UI placement for the popover. */
  placement?: React.ComponentProps<typeof InlineComboboxContent>['placement'];
}) {
  useEmojiSearch(null);
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );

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
              insertText(tx, emoji.emoji);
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
    return [...defineInputRule(emojiShortcodeRule)];
  },
});

export const EmojiKit = [
  EmojiPlugin,
  slotView('afterEditable', EmojiCombobox),
] as const;
