'use client';

import { RadicalIcon } from 'lucide-react';
import { hasPlugin, inlineEquationInsert, InlineEquationPlugin } from 'platejs';
import { useEditor, useEditorReadOnly } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function InlineEquationToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  if (!hasPlugin(editor, InlineEquationPlugin)) return null;

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly}
      onClick={() => {
        if (readOnly) return;

        inlineEquationInsert(editor);
      }}
      tooltip="Mark as equation"
    >
      <RadicalIcon />
    </ToolbarButton>
  );
}
