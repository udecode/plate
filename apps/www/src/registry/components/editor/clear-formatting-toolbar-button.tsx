'use client';

import { RemoveFormattingIcon } from 'lucide-react';
import {
  formattingClear,
  FormattingPlugin,
  hasPlugin,
  pluginShortcuts,
} from 'platejs';
import { focusEditor } from 'platejs/dom';
import { useEditor, useEditorReadOnly, useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

export function ClearFormattingToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <ToolbarButton tooltip="Clear formatting" {...props} disabled>
        <RemoveFormattingIcon />
      </ToolbarButton>
    );
  }

  return <MountedClearFormattingToolbarButton {...props} />;
}

function MountedClearFormattingToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const disabled =
    props.disabled || readOnly || !hasPlugin(editor, FormattingPlugin);
  const tooltipProps = { tooltip: 'Clear formatting', ...props };
  const shortcutProps = useShortcutProps(
    tooltipProps,
    disabled
      ? undefined
      : pluginShortcuts(editor, FormattingPlugin).find(
          (shortcut) => shortcut.name === 'clear'
        )?.keys
  );

  return (
    <ToolbarButton
      {...tooltipProps}
      {...shortcutProps}
      disabled={disabled}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;
        if (editor.readOnly) return;
        formattingClear(editor);
        focusEditor(editor);
      }}
    >
      <RemoveFormattingIcon />
    </ToolbarButton>
  );
}
