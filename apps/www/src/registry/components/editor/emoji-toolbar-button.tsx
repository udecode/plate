'use client';

import { SmileIcon } from 'lucide-react';
import { caretInto, insertText } from 'platejs';
import { useEditor, useEditorReadOnly } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

import { EmojiPicker } from './emoji-picker';

export function EmojiToolbarButton(
  props: React.ComponentPropsWithoutRef<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();

  return (
    <EmojiPicker
      onEmojiSelect={(emoji) => {
        if (editor.readOnly) return;

        editor.update((tx) => {
          if (!tx.state.selection) {
            caretInto(tx, tx.state.doc.size(), undefined, -1);
          }

          insertText(tx, emoji);
        });
      }}
    >
      <ToolbarButton disabled={readOnly} tooltip="Emoji" isDropdown {...props}>
        <SmileIcon />
      </ToolbarButton>
    </EmojiPicker>
  );
}
