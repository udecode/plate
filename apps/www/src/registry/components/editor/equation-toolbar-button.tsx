'use client';

import { RadicalIcon } from 'lucide-react';
import { BaseInlineEquationPlugin, inlineEquationInsert } from 'platejs/math';
import { useEditor, useEditorReadOnly } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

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

        inlineEquationInsert(editor);
      }}
      tooltip="Mark as equation"
    >
      <RadicalIcon />
    </ToolbarButton>
  );
}
