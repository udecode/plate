'use client';
import { RadicalIcon } from 'lucide-react';
import { BaseInlineEquationPlugin } from 'platejs/math';
import { useEditor, useEditorReadOnly } from 'platejs/react';
import type * as React from 'react';
import { ToolbarButton } from '@/components/editor/toolbar';

export function InlineEquationToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const inlineEquation = editor.plugin(BaseInlineEquationPlugin);

  if (!inlineEquation.installed) return null;

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly}
      onClick={() => {
        if (readOnly) return;

        inlineEquation.update.insert();
      }}
      tooltip="Mark as equation"
    >
      <RadicalIcon />
    </ToolbarButton>
  );
}
