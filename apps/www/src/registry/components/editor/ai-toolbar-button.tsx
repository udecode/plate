'use client';

import { AIPlugin } from 'platejs/ai/react';
import { useEditor, useEditorReadOnly } from 'platejs/react';
import * as React from 'react';

import { useEditorActionGuard } from '@/registry/components/editor/editor';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

export function AIToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const ai = editor.plugin(AIPlugin);
  const guard = useEditorActionGuard();
  const shortcutProps = useShortcutProps(
    props,
    ai.installed ? ai.shortcuts.show?.keys : undefined
  );

  if (!ai.installed) return null;

  return (
    <ToolbarButton
      {...props}
      {...shortcutProps}
      disabled={props.disabled || readOnly}
      onClick={() => {
        if (readOnly || (guard && !guard('ai'))) return;

        ai.api.show();
      }}
    />
  );
}
