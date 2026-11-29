'use client';

import { PaintbrushIcon } from 'lucide-react';
import { FormatPainterPlugin } from 'platejs/format-painter/react';
import { useEditor, useEditorReadOnly, useViewStore } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

export function FormatPainterToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();

  if (!editor.plugin(FormatPainterPlugin).installed) {
    return (
      <ToolbarButton tooltip="Paint format" {...props} disabled>
        <PaintbrushIcon />
      </ToolbarButton>
    );
  }

  return <MountedFormatPainterToolbarButton {...props} />;
}

function MountedFormatPainterToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const armed = useViewStore(FormatPainterPlugin, (state) => state.armed);
  const painter = editor.plugin(FormatPainterPlugin);
  const buttonProps = { tooltip: 'Paint format', ...props };
  // The button arms the painter; `paste` applies what `copy` picked up.
  const shortcutProps = useShortcutProps(
    buttonProps,
    painter.shortcuts.copy?.keys
  );

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      disabled={props.disabled || (readOnly && armed === 'off')}
      pressed={armed !== 'off'}
      onClick={(event) => {
        if (event.detail >= 2) painter.api.arm({ sticky: true });
        else if (armed === 'off') painter.api.arm();
        else painter.api.disarm();
      }}
    >
      <PaintbrushIcon />
    </ToolbarButton>
  );
}
