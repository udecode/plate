'use client';

import { PaintbrushIcon } from 'lucide-react';
import { getPluginViewStore, hasPlugin, pluginShortcuts } from 'platejs';
import {
  FormatPainterPlugin,
  useEditor,
  useEditorReadOnly,
  useOptionalEditor,
  formatPainterArm,
  formatPainterDisarm,
} from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

export function FormatPainterToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();

  if (!editor || !hasPlugin(editor, FormatPainterPlugin)) {
    return (
      <ToolbarButton
        aria-label="Paint format"
        tooltip="Paint format"
        {...props}
        disabled
      >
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
  const store = getPluginViewStore(editor, FormatPainterPlugin);
  const armed = React.useSyncExternalStore(
    store.subscribe,
    () => store.get('armed') ?? 'off',
    () => 'off'
  );
  // The accessible name stays "Paint format"; the tooltip teaches the modes.
  const buttonProps = {
    'aria-label': 'Paint format',
    tooltip:
      armed === 'off'
        ? 'Paint format (double-click to keep painting)'
        : 'Painting format (Esc to stop)',
    ...props,
  };
  // The button arms the painter; `paste` applies what `copy` picked up.
  const shortcutProps = useShortcutProps(
    buttonProps,
    pluginShortcuts(editor, FormatPainterPlugin).find(
      (shortcut) => shortcut.name === 'copy'
    )?.keys
  );

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      disabled={props.disabled || (readOnly && armed === 'off')}
      pressed={armed !== 'off'}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;
        if (event.detail >= 2) {
          if (editor.readOnly) return;

          formatPainterArm(editor, { sticky: true });

          return;
        }
        if (armed !== 'off') {
          formatPainterDisarm(editor);

          return;
        }
        if (editor.readOnly) return;

        formatPainterArm(editor);
      }}
    >
      <PaintbrushIcon />
    </ToolbarButton>
  );
}
