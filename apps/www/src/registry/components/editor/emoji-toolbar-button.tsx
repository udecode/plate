'use client';

import { SmileIcon } from 'lucide-react';
import { selectionGet, textInsert } from 'platejs';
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
        if (editor.state.readOnly || !selectionGet(editor)) return;

        editor.update({ history: 'new-batch' }, (tx) => {
          textInsert(tx, emoji);
        });
      }}
    >
      <ToolbarButton disabled={readOnly} tooltip="Emoji" isDropdown {...props}>
        <SmileIcon />
      </ToolbarButton>
    </EmojiPicker>
  );
}
