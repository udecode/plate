'use client';

import { RemoveFormattingIcon } from 'lucide-react';
import {
  FormattingPlugin,
  useEditor,
  useEditorReadOnly,
  useOptionalEditor,
} from 'platejs/react';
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
  const formatting = editor.plugin(FormattingPlugin);
  const disabled = props.disabled || readOnly || !formatting.installed;
  const tooltipProps = { tooltip: 'Clear formatting', ...props };
  const shortcutProps = useShortcutProps(
    tooltipProps,
    disabled ? undefined : formatting.shortcuts.clear?.keys
  );

  return (
    <ToolbarButton
      {...tooltipProps}
      {...shortcutProps}
      disabled={disabled}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;
        if (editor.read.view.isReadOnly()) return;
        formatting.update.clear();
        editor.api.dom.focus();
      }}
    >
      <RemoveFormattingIcon />
    </ToolbarButton>
  );
}
