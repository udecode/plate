'use client';

import { IndentIcon, OutdentIcon } from 'lucide-react';
import { IndentPlugin, useEditor, useEditorReadOnly } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';

export function IndentToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const indent = editor.plugin(IndentPlugin);

  if (!indent.installed) return null;

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly}
      tooltip="Indent"
      onClick={() => {
        if (readOnly) return;

        indent.update.increase();
        editor.api.dom.focus();
      }}
    >
      <IndentIcon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}

export function OutdentToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const indent = editor.plugin(IndentPlugin);

  if (!indent.installed) return null;

  return (
    <ToolbarButton
      {...props}
      disabled={props.disabled || readOnly}
      tooltip="Outdent"
      onClick={() => {
        if (readOnly) return;

        indent.update.decrease();
        editor.api.dom.focus();
      }}
    >
      <OutdentIcon className="[&:dir(rtl)]:-scale-x-100" />
    </ToolbarButton>
  );
}
